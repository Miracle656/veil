import { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedRef } from 'react-native-reanimated';

import { linkTo, type Doing } from '../../services/act';
import { fillWithTestMoney, readMoney } from '../../services/money';
import { OnNetwork } from '../../services/OnNetwork';
import { closed } from '../../services/open';
import {
  PERPS_MARKETS,
  closePosition,
  formatGuardPrice,
  formatUsdc,
  getUsdcForPerps,
  openPosition,
  pairOf,
  periodsFor,
  previewOf,
  quoteOpen,
  readChart,
  readMarkets,
  readTrader,
  settleTrade,
  stepsOf,
  type PerpsMarketInfo,
  type PositionNow,
  type Side,
} from '../../services/perps';
import { useDoing } from '../../services/useDoing';
import { useRead } from '../../services/useRead';
import { untilOver, useSettle, type Became } from '../../services/useSettle';
import {
  ActionButton,
  Button,
  Figure,
  Hairline,
  Head,
  Icon,
  IconButton,
  On,
  Pill,
  Press,
  Reading,
  Screen,
  Shape,
  SmallButton,
  Trouble,
  Words,
  sayBriefly,
  useGround,
  useMeasures,
  useOpened,
  useStay,
} from '../kit';
import { MoveRow, MoveSheet, QuietRow } from '../kit/MoveMoney';
import { AssetMark } from './AssetMark';
import { MARKET_ROW, periodsOf, picture, type Point } from './picture';
import { PriceChart, type ChartWords } from './PriceChart';
import { AmountSheet, CloseSheet, GuardSays, MarketSheet, PeriodSheet } from './sheets';
import { asNumber, dayWords, dollars, plain, positionWords, signed, spokenChart } from './words';

/**
 * Perps: gold is the market, ink is where the money is gone, and the leverage is cut
 * by the line between them. Long or short, how much, how many times, and one button.
 * Everything is read from the market's contract and its price guard; without a price
 * nothing opens and nothing closes, and the screen says why.
 */
export const Perps = () => (
  <OnNetwork waiting={<Waiting />}>
    {(network) => {
      const why = closed('perps', network);
      return why ? <Closed why={why} /> : <Trading />;
    }}
  </OnNetwork>
);

const Waiting = () => (
  <Screen on="gold" head={<Head title="Perps" />}>
    <View style={styles.alone}>
      <Reading />
    </View>
  </Screen>
);
const Closed = ({ why }: { why: string }) => (
  <Screen on="gold" head={<Head title="Perps" />}>
    <View style={styles.alone}>
      <Words>{why}</Words>
    </View>
  </Screen>
);

const UNIT = 10_000_000n;
/** What stands there before anything is chosen. */
const FIRST = 5n * UNIT;
const NO_POINTS: Point[] = [];
/** The price waits this long for its line. Then it is shown without one. */
const WAITS_MS = 3_000;

type What = 'open' | 'close' | 'money';
type Asked = 'market' | 'period' | 'amount' | 'move' | null;

function Trading() {
  const opened = useOpened();
  const body = useAnimatedRef<Animated.ScrollView>();

  const [info, setInfo] = useState<PerpsMarketInfo>(PERPS_MARKETS[0]);
  const [side, setSide] = useState<Side>('long');
  const [times, setTimes] = useState(5);
  const [chosen, setChosen] = useState<bigint | null>(null);
  const periods = useMemo(() => periodsOf(info.chart.source, periodsFor(info).map(({ ms }) => ms)), [info]);
  const [ms, setMs] = useState(15 * 60_000);
  const period = periods.find((p) => p.ms === ms) ?? periods[1] ?? periods[0];
  const [asked, setAsked] = useState<Asked>(null);
  const [moving, setMoving] = useState(false);
  /** The position that is asked about in the sheet, as it was when it was pressed. */
  const [closing, setClosing] = useState<PositionNow | null>(null);

  const { doing, busy, told, clear } = useDoing<Doing<any>>();
  const [what, setWhat] = useState<What>('open');
  useStay(busy);

  const every = 30_000;
  const markets = useRead(opened ? readMarkets : null, { every, pause: busy, last: readMarkets });
  const trader = useRead(opened ? readTrader : null, { every, pause: busy, last: readTrader });
  const money = useRead(opened ? readMoney : null, { every: 60_000, pause: busy || moving, last: readMoney });
  const readPrices = useCallback(() => readChart(info, period.ms), [info, period.ms]);
  const chart = useRead(opened ? readPrices : null, { every: 60_000, last: `chart ${info.slug} ${period.ms}` });

  // The price, the ring and the line come together. Once they were there, or the line takes
  // too long, the price of this market stays, also while another time is read.
  const lineRead = chart.is !== 'reading';
  const [stands, setStands] = useState<string | null>(null);
  useEffect(() => {
    if (!opened && !lineRead) return;
    const timer = setTimeout(() => setStands(info.slug), lineRead ? 0 : WAITS_MS);
    return () => clearTimeout(timer);
  }, [opened, lineRead, info.slug]);
  const whole = markets.is !== 'reading' && (lineRead || stands === info.slug);

  const all = markets.is === 'ready' ? markets.value : null;
  const now = all?.find((market) => market.info.slug === info.slug) ?? null;
  const me = trader.is === 'ready' ? trader.value : null;
  const purse = money.is === 'ready' ? money.value : null;
  const reading = markets.is === 'reading' || trader.is === 'reading';

  const steps = stepsOf(now?.maxLeverage ?? info.maxLeverage);
  const leverage = steps.includes(times) ? times : steps[steps.length - 1];
  const held = me?.usdc ?? null;
  // Five, or as many whole ones as there are.
  const start = held !== null && held >= UNIT && held < FIRST ? (held / UNIT) * UNIT : FIRST;
  const margin = chosen ?? start;

  const quote = now && me ? quoteOpen({ market: now, trader: me, side, margin: formatUsdc(margin, 7), leverage }) : null;
  const preview = now ? previewOf({ market: now, side, margin, leverage }) : null;
  const price = now?.market?.price ?? null;
  const gone = preview ? dollars(formatGuardPrice(preview.liquidationPrice, info.digits)) : null;
  const share = preview && price ? (Math.abs(asNumber(preview.liquidationPrice) - asNumber(price)) / asNumber(price)) * 100 : null;
  const long = side === 'long';

  const { again: marketsAgain } = markets;
  const { again: traderAgain } = trader;
  const { again: moneyAgain } = money;
  const again = useCallback(() => {
    marketsAgain();
    traderAgain();
    moneyAgain();
  }, [marketsAgain, traderAgain, moneyAgain]);

  // Until the network has said what became of the last one, nothing else is sent.
  const waiting = me?.waiting ?? null;
  const unknown = doing?.is === 'unknown' ? doing : null;
  const over = useMemo(() => untilOver(unknown?.until ?? null), [unknown]);
  useSettle(me, busy ? null : unknown ? (unknown.hash ?? 'sent') : (waiting?.hash ?? null), unknown && what === 'money' ? over : settleTrade, (became: Became | 'nothing') => {
    clear();
    setClosing(null);
    again();
    if (became !== 'nothing') sayBriefly(became === 'went-through' ? 'It went through.' : 'It did not go through. Nothing moved.');
  });
  const pending = !busy && waiting && (!unknown || what === 'close') ? { is: 'unknown', message: `${waiting.what}: Stellar has not answered yet, so it may still go through. Veil keeps asking.`, link: me ? linkTo(me.network, waiting.hash) : null } : null;

  /** The position that was just opened, until it was read. */
  const [opening, setOpening] = useState<bigint | null>(null);
  const arrived = opening !== null && !!me?.positions.some(({ id }) => id === opening);
  useEffect(() => {
    if (opening === null) return;
    if (arrived) {
      setOpening(null);
      return;
    }
    // Reading may be a ledger behind.
    const timer = setInterval(again, 3_000);
    const enough = setTimeout(() => setOpening(null), 20_000);
    return () => {
      clearInterval(timer);
      clearTimeout(enough);
    };
  }, [opening, arrived, again]);

  const press = async () => {
    if (!quote?.ok || busy) return;
    const { margin: put, leverage: by, side: way } = quote.quote;
    setWhat('open');
    const ended = await openPosition(quote.quote, told);
    if (ended.is === 'sent') {
      clear();
      setOpening(ended.value.id);
      sayBriefly(`Your ${by}x ${way} is open, with ${plain(put)} USDC.`, 4000);
      body.current?.scrollTo({ y: 0, animated: true });
    }
    if (ended.is === 'sent' || ended.is === 'unknown') again();
  };
  const close = async () => {
    if (!closing || !me || busy) return;
    setWhat('close');
    const ended = await closePosition(closing, me, told);
    if (ended.is === 'sent' || ended.is === 'unknown') again();
  };
  const getMoney = async () => {
    if (!me || busy) return;
    setWhat('money');
    const ended = await getUsdcForPerps(me, told);
    if (ended.is === 'sent') {
      clear();
      sayBriefly('10 test USDC are ready to use.');
    }
    if (ended.is === 'sent' || ended.is === 'unknown') again();
  };
  /** A spending account that nothing was ever sent to cannot buy anything yet. */
  const fill = async () => {
    if (!me || busy) return;
    setWhat('money');
    told({ is: 'sending' });
    const filled = await fillWithTestMoney(me.account).catch(() => false);
    if (filled) clear();
    else told({ is: 'refused', message: 'The test network did not give any test money just now. Try again in a moment.' });
    again();
  };

  // A word of an end belongs to what was on the screen then.
  const change = (then: () => void) => {
    if (busy) return;
    if (doing?.is === 'refused' || doing?.is === 'cancelled') clear();
    then();
  };

  const inFoot = what !== 'close' ? doing : null;
  const label = `Open ${leverage}x ${side}`;
  const inWallet = purse?.wallet.USDC ?? 0n;
  const foot = (() => {
    if (pending) return <ActionButton label={label} doing={pending} onPress={press} testID="open" />;
    if (reading) return <Button label={label} disabled testID="open" />;
    if (trader.is === 'failed') return <Trouble again={again}>{trader.message}</Trouble>;
    if (!me) return <ActionButton label={label} doing={null} why="Open or make a wallet first." onPress={press} testID="open" />;
    if (me.usdc === null || me.usdc === 0n) {
      if (inWallet > 0n) return <ActionButton label="Move USDC from your wallet" doing={null} onPress={() => setAsked('move')} testID="move-first" />;
      if (me.xlm === 0n) return <ActionButton label="Get test money" doing={inFoot} words={{ sending: 'Getting test money' }} onPress={() => void fill()} testID="fill" />;
      return <ActionButton label="Get 10 test USDC" doing={inFoot} words={{ sending: 'Getting test USDC' }} onPress={() => void getMoney()} testID="get-usdc" />;
    }
    return <ActionButton label={opening !== null ? 'Reading your position' : label} disabled={opening !== null || !now} doing={inFoot} why={quote && !quote.ok && opening === null ? quote.why : null} words={{ sending: what === 'open' ? 'Opening it' : 'Getting test USDC' }} onPress={() => void press()} testID="open" />;
  })();

  const points = whole && chart.is === 'ready' ? chart.value : NO_POINTS;
  const pair = pairOf(info);
  const noPrice = !!now && price === null;
  const tooLittle = !!me && !!me.usdc && me.usdc < margin;

  return (
    <Screen on="gold" headOn={long ? 'gold' : 'ink'} head={<Head title="Perps" />} footOn="ink" foot={foot} bodyRef={body} testID="perps">
      <Market
        points={points}
        at={chart.is === 'ready' ? chart.at : 0}
        long={long}
        price={!whole || price === null ? null : asNumber(price)}
        liquidation={whole && preview ? asNumber(preview.liquidationPrice) : null}
        reading={!whole}
        words={{
          price: whole && now?.price ? dollars(now.price) : null,
          change: !whole || price === null ? null : dayWords(now?.change ?? null),
          since: period.words,
          away: share === null ? null : `${share.toFixed(1)}%`,
          none: noPrice ? 'No price now' : null,
          leverage: `${leverage}x`,
        }}
        spoken={now ? spokenChart({ now, since: period.words, side, liquidation: gone }) : `${pair}. Loading`}
        onPeriod={() => setAsked('period')}
      >
        <On on={long ? 'gold' : 'ink'}>
          <View style={styles.row}>
            <Press label={`Market: ${pair}. Change it`} onPress={() => change(() => setAsked('market'))} style={styles.market} testID="market">
              <AssetMark code={info.code} size={24} />
              <Words as="label">{pair}</Words>
              <Icon name="down" size={18} weight={2} />
            </Press>
            <Pill
              options={['Long', 'Short'] as const}
              value={long ? 'Long' : 'Short'}
              onChange={(next) => change(() => setSide(next === 'Long' ? 'long' : 'short'))}
              names={{ Long: `Long: gains when ${info.code} rises`, Short: `Short: gains when ${info.code} falls` }}
              label="Long or short"
              testID="side"
            />
          </View>
        </On>
      </Market>

      <On on="ink">
        <Ticket>
          {me?.positions.map((position) => (
            <Position key={`${position.pair}-${position.id}`} held={position} here={pair} disabled={busy || !!waiting} onClose={() => change(() => setClosing(position))} />
          ))}
          {me && me.unread.length > 0 ? (
            <Words as="detail" muted live style={styles.said}>{`Your ${me.unread.join(' and ')} positions could not be read just now.`}</Words>
          ) : null}
          {markets.is === 'failed' ? (
            <Trouble again={again}>{markets.message}</Trouble>
          ) : now?.why ? (
            <Trouble again={again}>{now.why}</Trouble>
          ) : noPrice ? (
            <GuardSays info={info} />
          ) : (
            <Lose code={info.code} long={long} margin={plain(margin)} gone={gone} share={share} />
          )}
          {markets.is === 'ready' && markets.trouble ? (
            <Words as="detail" muted live style={styles.said}>{`These are the prices of ${clock(markets.at)}. ${markets.trouble}`}</Words>
          ) : null}

          <Hairline style={styles.rule} />
          <Put
            margin={margin}
            size={plain(margin * BigInt(leverage))}
            most={held}
            disabled={busy}
            onType={() => change(() => setAsked('amount'))}
            onChange={(next) => change(() => setChosen(next))}
          />
          <Pill
            fill
            options={steps.map((step) => `${step}x`)}
            value={`${leverage}x`}
            onChange={(next) => change(() => setTimes(parseInt(next, 10)))}
            names={Object.fromEntries(steps.map((step) => [`${step}x`, step === 1 ? 'Once' : `${step} times`]))}
            label="How many times your money"
            testID="leverage"
          />
          {preview ? (
            <Words as="detail" muted align="center" style={styles.cost}>
              <Strong>{`${formatUsdc(preview.openFee)} USDC`}</Strong>
              {' to open, then '}
              <Strong>{formatUsdc(preview.holdFeePerDay)}</Strong>
              {' a day.'}
            </Words>
          ) : reading ? (
            <View style={styles.cost}>
              <Shape width="70%" height={18} />
            </View>
          ) : null}
          {me && me.usdc ? (
            inWallet > 0n ? (
              <MoveRow money={purse} coin="USDC" disabled={busy} onPress={() => change(() => setAsked('move'))} />
            ) : tooLittle && me.xlm > 0n ? (
              <QuietRow words="10 more test USDC, for test XLM" action="Get it" disabled={busy || !!waiting} onPress={() => void getMoney()} testID="more-usdc" />
            ) : null
          ) : null}
        </Ticket>
      </On>

      <MarketSheet visible={asked === 'market'} onClose={() => setAsked(null)} markets={all} chosen={info} onChoose={(next) => { setInfo(next); setAsked(null); }} />
      <PeriodSheet visible={asked === 'period'} onClose={() => setAsked(null)} periods={periods} chosen={period.ms} onChoose={(next) => { setMs(next); setAsked(null); }} />
      <AmountSheet
        visible={asked === 'amount'}
        onClose={() => setAsked(null)}
        margin={margin}
        held={held}
        why={(typed) => {
          const said = now && me ? quoteOpen({ market: now, trader: me, side, margin: typed, leverage }) : null;
          return said && !said.ok ? said.why : null;
        }}
        onChoose={(next) => { setChosen(next); setAsked(null); }}
      />
      <MoveSheet
        visible={asked === 'move'}
        money={purse}
        coin="USDC"
        held={moving}
        onBusy={setMoving}
        onClose={() => { setAsked(null); again(); }}
        onMoved={(said) => { setAsked(null); again(); sayBriefly(said); }}
      />
      <CloseSheet
        held={closing}
        here={pair}
        doing={what === 'close' ? doing : null}
        onPress={() => void close()}
        onClose={() => {
          setClosing(null);
          if (doing && doing.is !== 'unknown') clear();
        }}
      />
    </Screen>
  );
}

const clock = (at: number) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** As high as it was the last time, so that it is there at once when the card is opened again. */
let lastHeight = 0;

/** The picture, as high as the screen leaves it, and what lies over it. */
function Market({ points, at, long, price, liquidation, reading, words, spoken, onPeriod, children }: { points: Point[]; at: number; long: boolean; price: number | null; liquidation: number | null; reading: boolean; words: ChartWords; spoken: string; onPeriod: () => void; children: React.ReactNode }) {
  const { width, small, text } = useMeasures();
  const least = small ? 236 : 268;
  const [height, setHeight] = useState(lastHeight);
  const [there] = useState(points.length > 0);
  const now = at || points[points.length - 1]?.time || 0;
  const drawn = useMemo(
    () => (height > 0 ? picture({ width, height, small, text, long, price, points, now, liquidation }) : null),
    [width, height, small, text, long, price, points, now, liquidation],
  );
  const { price: said, change, since, away, none, leverage } = words;
  const kept = useMemo(() => ({ price: said, change, since, away, none, leverage }), [said, change, since, away, none, leverage]);
  return (
    <View style={[styles.picture, { minHeight: least }]} onLayout={(e) => {
        lastHeight = Math.round(e.nativeEvent.layout.height);
        setHeight(lastHeight);
      }}>
      {/* The picture lies under them, and TalkBack hears it in one sentence. */}
      {children}
      <View accessible accessibilityRole="image" accessibilityLabel={spoken} style={styles.below} testID="picture">
        {drawn ? <PriceChart at={drawn} words={kept} width={width} height={height} small={small} long={long} reading={reading} there={there} /> : null}
      </View>
      {drawn && drawn.path ? (
        <Press label={`${words.since}. Show another time`} onPress={onPeriod} sink={1} style={[styles.period, { top: Math.min(height - 48, drawn.since - 15), width: 132 * text }]} testID="period" />
      ) : null}
    </View>
  );
}

function Ticket({ children }: { children: React.ReactNode }) {
  const { bg } = useGround();
  const { small } = useMeasures();
  return <View style={[styles.ticket, { backgroundColor: bg, paddingTop: small ? 2 : 6 }]}>{children}</View>;
}

const Strong = ({ children }: { children: string }) => (
  <Words as="detail" style={styles.strong}>
    {children}
  </Words>
);

/** "If XLM falls to this, you lose your 5 USDC", and the price. */
function Lose({ code, long, margin, gone, share }: { code: string; long: boolean; margin: string; gone: string | null; share: number | null }) {
  const { down } = useGround();
  const { small, narrow, width } = useMeasures();
  const way = share === null ? null : `${share.toFixed(1)}% ${long ? 'below' : 'above'} now`;
  return (
    <View style={styles.lose} accessible accessibilityLabel={gone ? `If ${code} ${long ? 'falls' : 'rises'} to ${gone}, you lose your ${margin} USDC. That is ${way}.` : 'Loading'} testID="lose">
      <Words style={styles.give}>{`If ${code} ${long ? 'falls' : 'rises'} to this, you lose your ${margin} USDC`}</Words>
      {gone && way ? (
        <View style={styles.right}>
          <Figure silent size={small ? 38 : 44} room={width * (narrow ? 0.44 : 0.45)} align="right" color={down}>
            {gone}
          </Figure>
          <Words as="pill" color={down} lines={1}>
            {way}
          </Words>
        </View>
      ) : (
        <View style={styles.shapes}>
          <Shape width={140} height={small ? 34 : 40} />
          <Shape width={104} height={16} />
        </View>
      )}
    </View>
  );
}

/** How much goes in: − and + by one, a tap on the figure to type it. */
function Put({ margin, size, most, disabled, onType, onChange }: { margin: bigint; size: string; most: bigint | null; disabled: boolean; onType: () => void; onChange: (next: bigint) => void }) {
  const { small, width } = useMeasures();
  const step = (by: bigint) => {
    const next = (margin / UNIT) * UNIT + (by > 0n ? UNIT : margin % UNIT === 0n ? -UNIT : 0n);
    onChange(next < UNIT ? UNIT : next);
  };
  return (
    <View style={[styles.put, small && styles.tighter]}>
      <Press label={`${plain(margin)} USDC goes in. Type another amount`} onPress={onType} disabled={disabled} style={styles.amount} testID="amount">
        <Figure silent size={small ? 38 : 44} unit="USDC" unitSize={16} room={width * 0.34} style={styles.own}>
          {plain(margin)}
        </Figure>
      </Press>
      <Words as="small" muted style={styles.give}>{`You put in.\nIt trades like ${size}.`}</Words>
      <IconButton icon="minus" label="1 USDC less" ring haptic disabled={disabled || margin <= UNIT} onPress={() => step(-1n)} testID="less" />
      <IconButton icon="plus" label="1 USDC more" ring haptic disabled={disabled || (most !== null && most > 0n && (margin / UNIT + 1n) * UNIT > most)} onPress={() => step(1n)} testID="more" />
    </View>
  );
}

/** What is open now: what it gains or loses, where it began, and the way out. */
function Position({ held, here, disabled, onClose }: { held: PositionNow; here: string; disabled: boolean; onClose: () => void }) {
  const { narrow, large } = useMeasures();
  const { quote } = held;
  const words = positionWords(held, here);
  const under = narrow && large;
  return (
    <On on={quote && quote.pnl < 0n ? 'coral' : 'teal'}>
      <Coloured style={[styles.position, under && styles.stacked]}>
        <View style={under ? null : styles.give} accessible accessibilityLabel={quote ? `${signed(quote.pnl)} USDC. ${words}` : words} testID="position">
          {quote ? (
            <Figure silent size={30}>{`${signed(quote.pnl)} USDC`}</Figure>
          ) : null}
          <Words as="detail" style={styles.close}>
            {quote ? words : `${words}. There is no price now, so it cannot be closed yet.`}
          </Words>
          {quote?.liquidatable ? (
            <Words as="detail" style={styles.close}>
              It has reached the price where your money is gone. Anyone can close it now.
            </Words>
          ) : null}
        </View>
        {quote ? <SmallButton label="Close it" onPress={onClose} disabled={disabled} testID="close-it" /> : null}
      </Coloured>
    </On>
  );
}
function Coloured({ children, style }: { children: React.ReactNode; style: object }) {
  return <View style={[{ backgroundColor: useGround().bg }, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  alone: { paddingHorizontal: 20, paddingTop: 8 },
  picture: { flexGrow: 1, flexShrink: 0, overflow: 'hidden' },
  below: { ...StyleSheet.absoluteFillObject, zIndex: -1 },
  row: { height: MARKET_ROW, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingLeft: 16, paddingRight: 16 },
  market: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8 },
  period: { position: 'absolute', right: 0, height: 48 },
  ticket: { paddingHorizontal: 20, marginTop: -1 },
  position: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 22, paddingVertical: 10, paddingLeft: 18, paddingRight: 12, marginHorizontal: -6, marginTop: 4, marginBottom: 10 },
  stacked: { flexDirection: 'column', alignItems: 'stretch', paddingRight: 18 },
  close: { lineHeight: 20 },
  said: { marginVertical: 6 },
  lose: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  give: { flex: 1, minWidth: 0 },
  right: { alignItems: 'flex-end' },
  shapes: { alignItems: 'flex-end', gap: 6 },
  rule: { marginTop: 12 },
  put: { flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 12 },
  tighter: { marginVertical: 8 },
  amount: { minHeight: 48, justifyContent: 'center' },
  own: { alignSelf: 'flex-start' },
  cost: { marginTop: 10, marginBottom: 2, alignItems: 'center' },
  strong: { fontFamily: 'Inter_600SemiBold' },
});
