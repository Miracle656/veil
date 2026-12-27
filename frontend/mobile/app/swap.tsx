import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { CoinButton, CoinSheet } from '../components/money/CoinSheet';
import { MoveFirst, missingFor, rowRoom, saidWhenMoved } from '../components/money/MoveFirst';
import { Parts } from '../components/money/Parts';
import { useKeyless } from '../components/money/useKeyless';
import { WALLET_NOT_READ, aboutFunds, linesRoom, onlyOnWebsite, sum, when } from '../components/money/words';
import { ActionButton, Amount, Block, Button, Figure, HEAD, Hairline, Head, IconButton, Keypad, LedgerLink, Line, Note, Reading, Screen, Shape, SmallButton, Trouble, Words, amountRoom, go, sayBriefly, useMeasures, useRolesOf } from '../components/kit';
import { QuietRow } from '../components/kit/MoveMoney';
import { useHiddenAmounts } from '../hooks/useHiddenAmounts';
import { useReduceMotion } from '../hooks/useReduceMotion';
import type { Doing } from '../services/act';
import { OnNetwork } from '../services/OnNetwork';
import { allOf, canMove, coinKey, figure, formatUnits, parseUnits, readSend, rounded } from '../services/send';
import { readPrice, sameSwapAsset, settleSwap, swap, swapAssetLabel, swapCoins, turnedOnFor, xlmNeeded, type Price, type SwapCoin } from '../services/swap';
import { useDoing } from '../services/useDoing';
import { useRead } from '../services/useRead';
import { TIME } from '../theme/measures';

const one = (value: string | string[] | undefined): string => (Array.isArray(value) ? value[0] : value) ?? '';

/** Said when `costs` is null: the offers are too far apart, or Stellar did not say what they are. */
const NOT_MEASURED = 'Veil could not work out the market price just now, so it cannot tell whether this one is good.';
const TEST_PRICES = 'Prices of test money are made up.';

/** What has to be seen on the form beside the amount: from the head to the rate, and from the keys to the button. */
const REST = 638;
/** The same where the keys have their full height. */
const ROOMY_REST = 715;
/** With less than this between the bars, what one gets is under the keys until the page moves. */
const LEAST = 634;
/** The XLM that the parts leave: enough for the way back, and for a move out of the wallet. */
const LEFT = 1_000_000n;

export default function SwapRoute() {
  const raw = useLocalSearchParams<{ from?: string; to?: string; amount?: string }>();
  const params = { from: one(raw.from), to: one(raw.to), amount: one(raw.amount) };
  return (
    <OnNetwork
      waiting={
        <Screen testID="swap-screen" head={<Head title="Swap" />}>
          <Block on="sand">
            <Reading />
          </Block>
        </Screen>
      }
    >
      {(network) => <Swap key={JSON.stringify(params)} network={network} params={params} />}
    </OnNetwork>
  );
}

/** One coin for another, on one block: how much, the check, and what came back. */
function Swap({ network, params }: { network: 'mainnet' | 'testnet'; params: { from: string; to: string; amount: string } }) {
  const router = useRouter();
  const calm = useReduceMotion();
  const { small, roomy, between, height, text, top: status } = useMeasures();
  const { mask } = useHiddenAmounts();
  const coins = useMemo(() => swapCoins(network), [network]);
  // Handed over by the assistant or a page: only what is listed here, and a plain amount.
  const named = (code: string) => coins.find((coin) => coin.code === code.toUpperCase());
  const [from, setFrom] = useState<SwapCoin>(() => named(params.from) ?? (named(params.to)?.issuer === null ? coins[1] : coins[0]));
  const [to, setTo] = useState<SwapCoin>(() => {
    const asked = named(params.to);
    return asked && !sameSwapAsset(asked, from) ? asked : from.issuer ? coins[0] : coins[1];
  });
  const [typed, setTyped] = useState(/^\d+(\.\d{1,7})?$/.test(params.amount) ? params.amount : '');
  const [step, setStep] = useState<'form' | 'check' | 'done'>('form');
  const [open, setOpen] = useState<'from' | 'to' | 'move' | null>(null);
  const [shown, setShown] = useState<Price | null>(null);
  const [got, setGot] = useState<bigint | null>(null);
  const [doneAt, setDoneAt] = useState(0);
  const [link, setLink] = useState<string | null>(null);
  const [movedAt, setMovedAt] = useState(0);
  const { doing, busy, told, clear } = useDoing<Doing<bigint | null>>();
  const funds = useRead(readSend, { every: 30_000, pause: busy });
  /** Money was moved, and what is missing now is known once the balance is read again. */
  const old = funds.is === 'ready' && funds.at < movedAt;
  const now = funds.is === 'ready' ? funds.value : null;
  const none = funds.is === 'ready' && !funds.value;
  const keyless = useKeyless(none);
  const account = now?.account ?? null;

  const has = now?.coins.find((coin) => coinKey(coin) === coinKey(from));
  const holds = !to.issuer || !!now?.lines.includes(coinKey(to));
  const pays = parseUnits(typed);
  // The XLM that has to stay free, whatever is paid. What can be spent of it is without one fee already.
  const needs = xlmNeeded(!holds);
  const freeXlm = now ? now.coins[0].spending + now.fee : 0n;
  const without = (kept: bigint) => (freeXlm > kept ? freeXlm - kept : 0n);
  const most = !now ? null : from.issuer ? (has?.spending ?? 0n) : without(needs);
  const over = most !== null && pays !== null && pays > most;
  const missing = now && has && pays !== null ? missingFor(now, has, pays, needs, freeXlm) : null;
  const move = missing?.is === 'move' ? missing : null;
  const xlmToo = missing?.is === 'xlm' ? missing.needs : null;
  /** So much is in neither place. */
  const nowhere = xlmToo !== null || (over && !move);
  /** Not possible with what there is, so nothing is moved for it. */
  const never = !nowhere ? null : !now?.walletRead ? WALLET_NOT_READ : xlmToo !== null ? `It needs ${formatUnits(xlmToo)} XLM too` : 'More than you have';
  const elsewhere = nowhere && now ? onlyOnWebsite(now, xlmToo !== null ? now.coins[0] : has) : null;
  /** XLM has to come in first, and nothing is moved before that. */
  const comesIn = xlmToo !== null && !!now?.walletRead && !elsewhere;
  const inWallet = now && has && !comesIn && !now.walletShut && canMove(has) ? has.wallet : 0n;
  const about = aboutFunds(funds);
  const row = (comesIn || inWallet > 0n ? rowRoom(text) : 0) + linesRoom(about, text);
  const { size, short } = amountRoom(between, (roomy ? ROOMY_REST : REST) + row, 104);

  // The price is asked for once one stops typing, and again while it is looked at.
  const [asked, setAsked] = useState<bigint | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(pays), pays === null ? 0 : 500);
    return () => clearTimeout(timer);
  }, [pays]);
  const read = useMemo(() => (account && asked !== null && asked === pays ? () => readPrice({ account, from, to, pays: asked, first: !holds }) : null), [account, asked, pays, from, to, holds]);
  const price = useRead(read, { every: 20_000, pause: busy || step !== 'form' });
  const quote = read && price.is === 'ready' ? price.value : null;
  const rate = quote && quote.pays > 0n ? `1 ${from.code} is ${rateOf(quote)} ${to.code}` : null;

  // The price is the point, and what is said about it: where not all of it fits, the page moves until it is above the keys.
  const body = useRef<Animated.ScrollView>(null);
  const unknown = network === 'mainnet' && quote?.costs === null;
  const says = read && price.is === 'failed' ? 'failed' : !quote ? null : quote.refuse ? 'refuse' : quote.warn ? 'warn' : unknown ? 'unknown' : between < LEAST + row ? 'price' : null;
  useEffect(() => {
    if (!says || step !== 'form') return;
    const soon = setTimeout(() => body.current?.scrollToEnd({ animated: !calm }), 60);
    return () => clearTimeout(soon);
  }, [says, step, calm]);
  // And back to the amount while that is typed.
  useEffect(() => body.current?.scrollTo({ y: 0, animated: !calm }), [typed, calm]);

  // ── The swap ──
  const rise = useSharedValue(1);
  const [rising, setRising] = useState(false);
  const again = funds.again;
  const landed = useCallback(
    (what: bigint | null, at: string | null) => {
      setGot(what);
      setLink(at);
      setDoneAt(Date.now());
      const show = () => {
        setStep('done');
        setRising(false);
        clear();
        again();
      };
      if (calm) return show();
      setRising(true);
      rise.value = 1;
      rise.value = go(0, TIME.paid, false, undefined, (finished) => {
        'worklet';
        if (finished) scheduleOnRN(show);
      });
    },
    [calm, rise, clear, again],
  );
  /** Held from the press on, so that a second one swaps nothing. */
  const swapping = useRef(false);
  const press = async () => {
    if (!shown || swapping.current) return;
    swapping.current = true;
    const ended = await swap(shown, told, setShown);
    if (ended.is === 'sent') landed(ended.value, ended.link);
    else swapping.current = false;
  };
  const lost = doing?.is === 'unknown' ? doing : null;
  useEffect(() => {
    if (!lost?.hash || !shown) return;
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const became = await settleSwap(shown, lost.hash!, lost.until);
      if (!here) return;
      if (became === 'went-through') landed(null, lost.link);
      else if (became === 'did-not') told({ is: 'refused', message: `It did not go through, and nothing was swapped. You can try again.${shown.first && holds ? ` ${turnedOnFor(to)}` : ''}` });
      else timer = setTimeout(() => void ask(), 4_000);
    };
    timer = setTimeout(() => void ask(), 3_000);
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [lost, shown, landed, told, holds, to]);

  const leave = useCallback(() => (router.canGoBack() ? router.back() : router.replace('/')), [router]);
  const change = useCallback(() => {
    clear();
    setStep('form');
  }, [clear]);
  const back = useCallback(() => {
    if (busy || rising) return sayBriefly('It is on its way. One moment.');
    if (step === 'check' && !lost) change();
    else leave();
  }, [busy, rising, step, lost, change, leave]);
  useFocusEffect(
    useCallback(() => {
      if (step === 'form') return;
      const heard = BackHandler.addEventListener('hardwareBackPress', () => {
        back();
        return true;
      });
      return () => heard.remove();
    }, [step, back]),
  );
  const teal = useRolesOf('teal');
  const rises = useAnimatedStyle(() => ({ transform: [{ translateY: rise.value * height }] }));

  if (step !== 'form' && shown) {
    const done = step === 'done';
    const read = funds.is === 'ready' && funds.at > doneAt ? now?.coins.find((coin) => coinKey(coin) === coinKey(to)) : undefined;
    return (
      <View style={styles.all}>
        <Screen
          testID="swap-check-screen"
          head={<Head title={done ? 'Swapped' : 'Swap'} onBack={back} />}
          footOn={done ? 'teal' : 'sand'}
          foot={done ? <Button label="Done" onPress={leave} testID="swap-done" /> : <ActionButton label="Swap with your passkey" words={{ sending: 'Swapping' }} doing={doing} why={shown.refuse} onPress={() => void press()} testID="swap-confirm" />}
        >
          <Block on={done ? 'teal' : 'sand'} style={small && styles.tight}>
            <View style={styles.top}>
              <Words as="heading" style={styles.heading}>{done ? (got === null ? 'It is done. You paid' : 'You got') : lost ? 'Not known yet' : 'Check it'}</Words>
              {done || busy || lost || rising ? null : <SmallButton label="Change it" outline onPress={change} testID="swap-change" />}
            </View>
            {/* What came back is on the ledger; until it is read, only what was paid is known. */}
            <Figure size={small ? 96 : 152} unit={done && got !== null ? to.code : from.code}>
              {figure(done && got !== null ? got : shown.pays)}
            </Figure>
            {done ? (
              <>
                {got === null ? null : <Line name="You paid" value={sum(shown.pays, from.code)} />}
                <Line name="When" value={when(doneAt)} />
                {read ? <Line name="You have now" value={mask(sum(read.account + read.wallet, to.code))} /> : null}
              </>
            ) : (
              <>
                <Line name="You get about" value={`${rounded(shown.gets)} ${to.code}`} />
                <Line name="Never less than" value={`${rounded(shown.least)} ${to.code}`} />
                <Line name="Price" value={`1 ${from.code} is ${rateOf(shown)} ${to.code}`} />
                {network === 'testnet' ? null : <Line name="Lost against the market price" value={shown.costs === null ? 'Not known' : `${shown.costs.toFixed(2)}%`} />}
                <Line name="Coin you get" value={swapAssetLabel(to, network)} />
                {shown.exchangeFee ? <Line name="Exchange fee" value={shown.exchangeFee} /> : null}
                {shown.veilFee ? <Line name="Veil’s fee" value={`${shown.veilFee.amount} ${shown.veilFee.assetCode}`} /> : null}
                <Line name="Network fee" value={shown.fee} />
                {network === 'testnet' || shown.costs === null ? <Words as="detail" muted style={styles.said}>{network === 'testnet' ? TEST_PRICES : NOT_MEASURED}</Words> : null}
                {shown.warn ? <Note testID="swap-warning">{shown.warn}</Note> : null}
                {holds ? null : <Words as="detail" style={styles.said}>{`You hold ${to.code} for the first time. Stellar keeps 0.5 XLM of yours aside for it, and gives it back when you stop.`}</Words>}
              </>
            )}
            <View style={styles.grow} />
            {done ? (
              <View style={styles.ledger}>
                <LedgerLink link={link} />
              </View>
            ) : null}
          </Block>
        </Screen>
        {rising ? <Animated.View pointerEvents="none" style={[styles.rise, { backgroundColor: teal.bg, top: status + HEAD + 4 }, rises]} /> : null}
      </View>
    );
  }

  const choose = (which: 'from' | 'to', key: string) => {
    const coin = coins.find((it) => coinKey(it) === key);
    if (!coin) return;
    // The coin of the other side changes places with this one.
    if (which === 'from') {
      if (sameSwapAsset(coin, to)) setTo(from);
      setFrom(coin);
    } else {
      if (sameSwapAsset(coin, from)) setFrom(to);
      setTo(coin);
    }
    setOpen(null);
  };
  const label = keyless ? 'Sign in with your passkey first' : none ? 'Open or make a wallet first' : funds.is === 'failed' ? 'Try again' : !now || old ? 'Reading your balance' : pays === null ? 'Type an amount' : move ? 'Move it first' : (never ?? (quote ? 'Check it' : price.is === 'failed' ? 'No price just now' : 'Asking for a price'));
  const moves = move?.coin ?? has;
  return (
    <View style={styles.all}>
      <Screen
        testID="swap-screen"
        head={<Head title="Swap" onBack={leave} />}
        footOn="sand"
        bodyRef={body}
        keys={<Keypad value={typed} onChange={setTyped} />}
        foot={
          <Button
            label={label}
            busy={funds.is === 'reading' || old || (!!read && price.is === 'reading' && !move && !never)}
            disabled={!none && funds.is !== 'failed' && (pays === null || (!move && (!!never || !quote)))}
            onPress={() => {
              if (keyless) return router.push('/login');
              if (none) return router.replace('/');
              if (funds.is === 'failed') return funds.again();
              if (move) return setOpen('move');
              setShown(quote);
              setStep('check');
            }}
            testID="swap-next"
          />
        }
      >
        <Block on="sand" style={!roomy && styles.tightest}>
          <View style={styles.top}>
            <Words as="label">You pay</Words>
            <CoinButton code={from.code} label="You pay" onPress={() => setOpen('from')} testID="swap-from" />
          </View>
          <Amount unit={from.code} size={size} testID="swap-amount">
            {typed}
          </Amount>
          <Hairline />
          <View style={styles.under}>
            {funds.is === 'reading' ? <Shape width={140} /> : most !== null ? <Words as="label" muted num style={styles.plain} testID="swap-available">{`${mask(rounded(most))} ${from.code} available`}</Words> : null}
          </View>
          {about.map((line) => <Words key={line} as="detail" muted style={styles.said}>{line}</Words>)}
          {elsewhere ? <Words as="detail" muted style={styles.said}>{elsewhere}</Words> : null}
          {/* On a small phone these make room for what one gets, once something is typed. */}
          {funds.is === 'failed' ? <Trouble>{funds.message}</Trouble> : short && typed ? null : <Parts most={most === null || from.issuer ? most : without(needs > LEFT ? needs : LEFT)} onPick={setTyped} />}
          {inWallet > 0n ? <QuietRow words={`${rounded(inWallet)} ${from.code} more is in your wallet`} action="Move it" onPress={() => setOpen('move')} /> : null}
          {comesIn ? <QuietRow words="Put more XLM in first" action="Receive" onPress={() => router.push('/receive')} /> : null}
          <View style={[styles.top, styles.second]}>
            <Words as="label">You get about</Words>
            <CoinButton code={to.code} label="You get" onPress={() => setOpen('to')} testID="swap-to" />
          </View>
          <View style={[styles.gets, { minHeight: roomy ? 64 : 48 }]}>
            <View style={styles.sum}>
              {quote ? (
                <Figure size={roomy ? 56 : 40} unit={to.code} testID="swap-gets">
                  {rounded(quote.gets)}
                </Figure>
              ) : read && price.is === 'reading' ? (
                <Shape width={160} height={roomy ? 48 : 36} />
              ) : null}
            </View>
            <IconButton
              icon="swap"
              label="The other way round"
              haptic
              ring
              onPress={() => {
                setFrom(to);
                setTo(from);
              }}
              testID="swap-flip"
            />
          </View>
          {rate ? <Words as="detail" muted>{network === 'testnet' ? `${rate}, a made-up price` : rate}</Words> : null}
          {unknown ? <Words as="detail" muted style={styles.said}>{NOT_MEASURED}</Words> : null}
          {read && price.is === 'failed' ? <Note tone="bad" testID="swap-error">{price.message}</Note> : null}
          {quote?.refuse ? <Note tone="bad" testID="swap-error">{quote.refuse}</Note> : quote?.warn ? <Note testID="swap-warning">{quote.warn}</Note> : null}
        </Block>
      </Screen>
      <CoinSheet
        visible={open === 'from' || open === 'to'}
        onClose={() => setOpen(null)}
        title={open === 'to' ? 'What do you want?' : 'What do you pay with?'}
        coins={coins.map((coin) => {
          const held = now?.coins.find((it) => coinKey(it) === coinKey(coin));
          const all = now && held && allOf(now, held);
          return { ...coin, has: all ? mask(all) : null };
        })}
        picked={coinKey(open === 'to' ? to : from)}
        onPick={(key) => choose(open === 'to' ? 'to' : 'from', key)}
      />
      {now && moves && canMove(moves) ? (
        <MoveFirst
          visible={open === 'move'}
          onClose={() => setOpen(null)}
          ticket={now}
          coin={moves.code}
          move={move?.units ?? moves.wallet}
          why={moves === has ? 'Your wallet’s contract holds it, and a swap leaves from your spending account.' : 'A swap needs XLM beside the money, and your wallet’s contract holds it.'}
          onMoved={() => {
            setOpen(null);
            setMovedAt(Date.now());
            funds.again();
            sayBriefly(saidWhenMoved(move, 'It is moved, and ready to swap.'));
          }}
        />
      ) : null}
    </View>
  );
}

/** What one of the first coin is worth in the second, four digits that count. */
export function rateOf({ pays, gets }: Pick<Price, 'pays' | 'gets'>): string {
  const rate = Number(gets) / Number(pays);
  return rate >= 1 ? rate.toLocaleString('en-US', { maximumFractionDigits: 4 }) : formatUnits(BigInt(Math.round(Number(rate.toPrecision(4)) * 1e7)));
}

const styles = StyleSheet.create({
  all: { flex: 1 },
  tight: { paddingTop: 10 },
  tightest: { paddingTop: 10, paddingBottom: 0 },
  top: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  second: { marginTop: 10 },
  // As wide as there is room: its words change in place.
  heading: { flex: 1 },
  gets: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  sum: { flex: 1 },
  under: { minHeight: 36, paddingVertical: 6, alignItems: 'flex-end', justifyContent: 'center' },
  plain: { fontFamily: 'Inter_400Regular' },
  said: { paddingVertical: 6 },
  grow: { flexGrow: 1, minHeight: 4 },
  ledger: { flexDirection: 'row', justifyContent: 'center' },
  rise: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: 32, borderTopRightRadius: 32 },
});
