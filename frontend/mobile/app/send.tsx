import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { CoinButton, CoinSheet } from '../components/money/CoinSheet';
import { LittleCard } from '../components/money/Little';
import { MemoSheet } from '../components/money/MemoSheet';
import { MoveFirst } from '../components/money/MoveFirst';
import { Parts } from '../components/money/Parts';
import { Scanner } from '../components/money/Scanner';
import { SendLink } from '../components/money/SendLink';
import { ToSheet } from '../components/money/ToSheet';
import { useKeyless } from '../components/money/useKeyless';
import { WALLET_NOT_READ, aboutFunds, onlyOnWebsite, sum, sums, when } from '../components/money/words';
import {
  ActionButton,
  Address,
  Amount,
  Block,
  Button,
  Figure,
  HEAD,
  Hairline,
  Head,
  Icon,
  Keypad,
  LedgerLink,
  Line,
  Note,
  Press,
  Reading,
  Screen,
  Shape,
  SmallButton,
  Trouble,
  Words,
  amountRoom,
  go,
  sayBriefly,
  short,
  useMeasures,
  useRolesOf,
} from '../components/kit';
import { QuietRow } from '../components/kit/MoveMoney';
import { useWallet } from '../components/WalletProvider';
import { useContacts } from '../hooks/useContacts';
import { useCurrency } from '../hooks/useCurrency';
import { useHiddenAmounts } from '../hooks/useHiddenAmounts';
import { useReduceMotion } from '../hooks/useReduceMotion';
import { TIME } from '../theme/measures';
import type { Doing } from '../services/act';
import { mostAtOnce, readAlreadyPaid, type CameIn } from '../services/deposits';
import {
  allOf,
  canMove,
  coinKey,
  mostOf,
  figure,
  forOtherNetwork,
  formatUnits,
  heldFor,
  offered,
  parseUnits,
  quoteSend,
  readSend,
  readTo,
  rounded,
  send,
  settleSend,
  sourceOf,
  withAsked,
  type Asked,
  type Held,
  type Memo,
  type Recipient,
  type SendNow,
  type SendQuote,
} from '../services/send';
import { carried } from '../lib/deepLinks';
import { OnNetwork } from '../services/OnNetwork';
import { useDoing } from '../services/useDoing';
import { useRead } from '../services/useRead';

type Params = { to?: string; link?: string; amount?: string; asset?: string; issuer?: string; memo?: string; memo_type?: string; network?: string; n?: string; mode?: string };
const one = (value: string | string[] | undefined): string => (Array.isArray(value) ? value[0] : value) ?? '';

/** What has to be seen on the form beside the amount: from the head to whom it is for and one row more, and from the keys to the button. */
const REST = 625;

export default function SendRoute() {
  const raw = useLocalSearchParams<Params>();
  const params = Object.fromEntries((['to', 'link', 'amount', 'asset', 'issuer', 'memo', 'memo_type', 'network', 'n'] as const).map((name) => [name, carried(one(raw[name]))])) as Required<Omit<Params, 'mode'>>;
  // A second link that comes while Send is open is another payment.
  const which = JSON.stringify(params);
  if (one(raw.mode) === 'link') return <OnNetwork waiting={<Waiting />}>{() => <SendLink amount={params.amount} asset={params.asset} />}</OnNetwork>;
  return <OnNetwork waiting={<Waiting />}>{() => <Send key={which} params={params} />}</OnNetwork>;
}

const Waiting = () => (
  <Screen testID="send-screen" head={<Head title="Send money" beside={<LittleCard />} />}>
    <Block on="sand">
      <Reading />
    </Block>
  </Screen>
);

function Send({ params }: { params: Required<Omit<Params, 'mode'>> }) {
  const router = useRouter();
  const calm = useReduceMotion();
  const { wallet } = useWallet();
  const { contacts } = useContacts();
  const { small, roomy, between, height, top: status } = useMeasures();
  const { size, short: tight } = amountRoom(between, REST, 152);
  const { doing, busy, told, clear } = useDoing<Doing>();
  const funds = useRead(readSend, { every: 30_000, pause: busy });
  const [movedAt, setMovedAt] = useState(0);
  /** Money was moved, and what is missing now is known once the balance is read again. */
  const old = funds.is === 'ready' && funds.at < movedAt;
  const now = funds.is === 'ready' ? funds.value : null;
  // Read, and there is none: a link can open Send on a phone without a wallet.
  const none = funds.is === 'ready' && !funds.value;
  const keyless = useKeyless(none);

  const [step, setStep] = useState<'form' | 'check' | 'sent'>('form');
  const [typed, setTyped] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [to, setTo] = useState<Recipient | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [memo, setMemo] = useState<Memo | null>(null);
  /** Why the link or the code that opened this cannot be used. */
  const [refused, setRefused] = useState<string | null>(null);
  const [open, setOpen] = useState<'coin' | 'to' | 'scan' | 'memo' | 'move' | null>(null);
  const [checking, setChecking] = useState(false);
  const [quoted, setQuoted] = useState<SendQuote | null>(null);
  const [no, setNo] = useState<{ why: string; move?: bigint; memo?: true } | null>(null);
  const [sentAt, setSentAt] = useState(0);
  const [link, setLink] = useState<string | null>(null);

  /** What a link filled in, while nobody has typed over it. */
  const filled = useRef<string | null>(null);
  const fill = useCallback((next: Recipient, wants: Asked) => {
    setTo(next);
    setAsked(wants.asset || wants.amount ? wants : null);
    const first = wants.amount && toBegin(next, parseUnits(wants.amount)!);
    if (first) setTyped(first);
    filled.current = first || null;
    if (wants.asset) setPicked(null);
    setMemo(wants.memo);
    setRefused(null);
    setNo(null);
    setOpen(null);
  }, []);

  // What a link says is used whole or not at all.
  const named = params.network || params.n;
  const [opening, setOpening] = useState(!!(params.to || params.link || named));
  useEffect(() => {
    if (!params.to && !params.link && !named) {
      if (/^\d+(\.\d{1,7})?$/.test(params.amount)) setTyped(params.amount);
      if (params.asset) setPicked(params.issuer ? `${params.asset}:${params.issuer}` : params.asset);
      return;
    }
    let here = true;
    void (async () => {
      const other = named ? await forOtherNetwork(named) : null;
      if (other) {
        if (!here) return;
        setRefused(other);
        return setOpening(false);
      }
      let read = await readTo(params.link || params.to);
      if (read.is === 'ready' && !params.link) {
        read = await withAsked(read, { amount: params.amount, code: params.asset, issuer: params.issuer, memo: params.memo, memoType: params.memo_type });
      }
      if (!here) return;
      if (read.is === 'ready') fill(read.to, read.asked);
      else setRefused(read.is === 'no' ? read.why : 'The address in this link is not right. Ask for the link again.');
      setOpening(false);
    })();
    return () => {
      here = false;
    };
    // The key of this component is its link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── The coin ──
  const wanted = picked ?? (asked?.asset ? coinKey(asked.asset) : null);
  const coin = now ? (wanted ? now.coins.find((held) => coinKey(held) === wanted) : now.coins[0]) : undefined;
  const lacks = now && wanted && !coin ? `This request is for ${wanted.split(':')[0]}, which this wallet does not hold.` : null;
  const code = coin?.code ?? wanted?.split(':')[0] ?? 'XLM';

  // ── What can be sent ──
  const amount = parseUnits(typed);
  const alone = to?.kind === 'numbered' || !!memo;
  const held = now && coin ? heldFor(now, coin, to) : null;
  const all = now && held ? mostOf(now, held, alone) : null;
  const atOnce = to?.request ? mostAtOnce(to.request) : null;
  const parts = now && coin ? offered(now, coin, to, alone) : null;
  const most = parts !== null && atOnce !== null && atOnce < parts ? atOnce : parts;
  const source = now && held && amount !== null ? sourceOf(now, held, amount, alone) : null;
  const move = no?.move ?? (source && 'move' in source ? source.move : null);
  const over = !!source && 'most' in source;

  const already = useAlreadyPaid(to);
  // Some of it came in before: what is left takes the place of all of it.
  useEffect(() => {
    const rest = to?.request && already && already !== 'unknown' && already.state === 'part' ? leftOf(to.request, already) : null;
    if (!to || !rest || filled.current === null) return;
    const next = toBegin(to, rest);
    const was = filled.current;
    filled.current = null;
    setTyped((now) => (now === was ? next : now));
  }, [to, already]);
  const who = to ? (contacts.find(({ address }) => address === to.address || address === to.behind)?.name ?? to.name) : null;

  const check = async (memoNow = memo) => {
    if (!now || !coin || !to || checking) return;
    setChecking(true);
    setNo(null);
    clear();
    const answer = await quoteSend({ now, coin, typed, to, memo: memoNow }).catch(() => ({ ok: false as const, why: 'Stellar did not answer just now. Check your connection, then try again in a moment.' }));
    setChecking(false);
    if (answer.ok) {
      setQuoted(answer.quote);
      setStep('check');
      return;
    }
    setNo({ why: answer.why, move: 'move' in answer ? answer.move : undefined, memo: 'memo' in answer ? answer.memo : undefined });
    if ('memo' in answer && answer.memo) setOpen('memo');
  };

  // ── The payment ──
  const rise = useSharedValue(1);
  const [rising, setRising] = useState(false);
  const again = funds.again;
  const landed = useCallback(
    (at: string | null) => {
      setSentAt(Date.now());
      setLink(at);
      const show = () => {
        setStep('sent');
        setRising(false);
        clear();
        again();
      };
      if (calm) return show();
      setRising(true);
      rise.value = 1;
      rise.value = go(0, TIME_RISE, false, undefined, (finished) => {
        'worklet';
        if (finished) scheduleOnRN(show);
      });
    },
    [calm, rise, clear, again],
  );
  /** Held from the press on: a second one before the first is drawn, or while teal comes up, pays nothing. */
  const paying = useRef(false);
  const pay = async () => {
    if (!quoted || paying.current) return;
    paying.current = true;
    const ended = await send(quoted, wallet.deploy, told);
    if (ended.is === 'sent') landed(ended.link);
    else paying.current = false;
  };
  // Not known: ask what became of it, and say so here.
  const lost = doing?.is === 'unknown' ? doing : null;
  useEffect(() => {
    if (!lost?.hash || !quoted) return;
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const became = await settleSend(quoted, lost.hash!, lost.until);
      if (!here) return;
      if (became === 'went-through') landed(lost.link);
      else if (became === 'did-not') told({ is: 'refused', message: 'It did not go through, and nothing left your wallet. You can send it again.' });
      else timer = setTimeout(() => void ask(), 4_000);
    };
    timer = setTimeout(() => void ask(), 3_000);
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [lost, quoted, landed, told]);

  const leave = useCallback(() => (router.canGoBack() ? router.back() : router.replace('/')), [router]);
  const change = useCallback(() => {
    clear();
    setStep('form');
  }, [clear]);
  const back = useCallback(() => {
    if (busy || rising) return sayBriefly('It is on its way. One moment.');
    // A payment that may still go through is not put before anybody again.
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

  if (step !== 'form' && quoted) {
    const sent = step === 'sent';
    const full = !sent && !!quoted.note && !roomy;
    return (
      <View style={styles.all}>
        <Screen
          testID="send-screen"
          head={<Head title={sent ? 'Money sent' : 'Send money'} beside={<LittleCard />} onBack={back} />}
          footOn={sent ? 'teal' : 'sand'}
          foot={
            sent ? (
              <Button label="Done" onPress={leave} testID="send-done" />
            ) : (
              <>
                {/* Directly above the button, so that nobody presses it without having seen it. */}
                {lost ? null : (
                  <Words as="detail" muted align="center" style={styles.warn}>
                    It arrives in seconds, and it can’t be undone.
                  </Words>
                )}
                <ActionButton label={quoted.passkey ? 'Confirm with your passkey' : 'Send it'} doing={doing} onPress={() => void pay()} testID="send-submit" />
              </>
            )
          }
        >
          <Block on={sent ? 'teal' : 'sand'} style={(small || full) && styles.tight}>
            <Check quote={quoted} who={who} sent={sent} full={full} at={sentAt} link={link} asked={asked} already={already} unknown={!!lost} onChange={busy || lost || rising ? undefined : change} onMemo={busy || lost || rising ? undefined : () => setOpen('memo')} have={funds.is === 'ready' && funds.at > sentAt ? now : null} />
          </Block>
        </Screen>
        {rising ? (
          <Animated.View pointerEvents="none" style={[styles.rise, { backgroundColor: teal.bg, top: status + HEAD + 4 }, rises]} testID="send-rise" />
        ) : null}
        <MemoSheet
          visible={open === 'memo'}
          onClose={() => setOpen(null)}
          memo={memo}
          to={to}
          onKeep={(next) => {
            setMemo(next);
            setOpen(null);
            change();
            void check(next);
          }}
        />
      </View>
    );
  }

  const label = keyless ? 'Sign in with your passkey first' : none ? 'Open or make a wallet first' : funds.is === 'failed' ? 'Try again' : opening ? 'Opening it' : !now || old ? 'Reading your balance' : checking ? 'Checking' : lacks ? 'Choose another coin' : amount === null ? 'Type an amount' : over ? (now.walletRead ? 'More than you have' : WALLET_NOT_READ) : move ? 'Move it first' : !to ? 'Who is it for?' : 'Check it';
  const press = keyless ? () => router.push('/login') : none ? () => router.replace('/') : funds.is === 'failed' ? funds.again : lacks ? () => setOpen('coin') : move ? () => setOpen('move') : !to ? () => setOpen('to') : () => void check();
  const worth = coin?.usd != null && amount !== null ? coin.usd * (Number(amount) / 1e7) : null;
  return (
    <View style={styles.all}>
      <Screen
        testID="send-screen"
        head={<Head title="Send money" beside={<LittleCard />} onBack={leave} />}
        footOn="sand"
        keys={
          <Keypad
            value={typed}
            onChange={(next) => {
              setNo(null);
              setRefused(null);
              setTyped(next);
            }}
          />
        }
        foot={
          <View style={styles.foot}>
            {refused ? <Note tone="bad" testID="send-refused">{refused}</Note> : null}
            {no && !no.move ? <Note tone="bad" testID="send-error">{no.why}</Note> : null}
            <Button label={label} onPress={press} busy={funds.is !== 'failed' && (checking || opening || funds.is === 'reading' || old)} disabled={funds.is !== 'failed' && !none && !lacks && (amount === null || over)} testID="send-check" />
          </View>
        }
      >
        <Block on="sand" style={!roomy && styles.tight}>
          <View style={styles.top}>
            <Words as="label">Amount</Words>
            <CoinButton code={code} label="You send" onPress={now && now.coins.length > 1 ? () => setOpen('coin') : undefined} testID="send-coin" />
          </View>
          <Amount unit={code} size={size} testID="send-amount">
            {typed}
          </Amount>
          <Hairline />
          <Under funds={funds} worth={worth} most={all} code={code} lacks={lacks} />
          {/* Whom it is for has to be seen above the keys: on a small phone this row makes room for it, once something is typed. */}
          {tight && typed ? null : (
            <Parts
              most={most}
              onPick={(next) => {
                setNo(null);
                setTyped(next);
              }}
            />
          )}
          <Whom to={to} who={who} onPress={() => setOpen('to')} />
          {asked ? <Wanted asked={asked} to={to} already={already} pays={coin && amount !== null ? { coin, amount } : null} /> : null}
          {coin && now && held?.wallet && (now.walletShut || (all !== null && all < coin.spending + coin.wallet && canMove(coin))) ? (
            now.walletShut ? (
              <Words as="detail" muted style={styles.said}>{onlyOnWebsite(now, coin)}</Words>
            ) : (
              <QuietRow words={alone || coin.wallet < coin.spending ? `${rounded(coin.wallet)} ${code} more is in your wallet` : `${rounded(coin.spending)} ${code} more is in your spending account`} action="Move it" onPress={() => setOpen('move')} testID="send-move" />
            )
          ) : null}
        </Block>
      </Screen>
      <CoinSheet
        visible={open === 'coin'}
        onClose={() => setOpen(null)}
        title="What do you send?"
        coins={(now?.coins ?? []).map((held) => ({ ...held, has: allOf(now!, held) }))}
        picked={coin ? coinKey(coin) : null}
        onPick={(key) => {
          setPicked(key);
          setNo(null);
          setOpen(null);
        }}
      />
      <ToSheet visible={open === 'to'} onClose={() => setOpen(null)} onReady={fill} onScan={() => setOpen('scan')} contacts={contacts} now={to?.address ?? null} />
      <Scanner
        visible={open === 'scan'}
        onClose={() => setOpen('to')}
        onCode={(text) =>
          void readTo(text).then((read) => {
            if (read.is === 'ready') return fill(read.to, read.asked);
            setRefused(read.is === 'no' ? read.why : 'There is no Stellar address in this code.');
            setOpen(null);
          })
        }
      />
      <MemoSheet
        visible={open === 'memo'}
        onClose={() => setOpen(null)}
        memo={memo}
        to={to}
        needed={!!no?.memo}
        onKeep={(next) => {
          setMemo(next);
          setNo(null);
          setOpen(null);
        }}
      />
      {now && coin && canMove(coin) ? (
        <MoveFirst
          visible={open === 'move'}
          onClose={() => setOpen(null)}
          ticket={now}
          coin={coin.code}
          move={move ?? coin.wallet}
          why={alone ? 'Your wallet’s contract holds it, and this payment has to leave from your spending account.' : 'Part of it is in your wallet’s contract and part in your spending account. One payment leaves from one place.'}
          onMoved={() => {
            setOpen(null);
            setNo(null);
            setMovedAt(Date.now());
            funds.again();
            sayBriefly('It is moved, and ready to send.');
          }}
        />
      ) : null}
    </View>
  );
}

const TIME_RISE = TIME.paid;

/** What to fill in of `units`: all of it, or as much as is paid at a time. */
const toBegin = ({ request }: Recipient, units: bigint): string => {
  const most = request && mostAtOnce(request);
  return formatUnits(most && most < units ? most : units);
};
/** What is still to come of the sum in a link, in its own coin. */
const leftOf = ({ asset, amount }: { asset: string | null; amount: bigint | null }, { totals }: CameIn): bigint | null =>
  asset && amount !== null ? amount - ((totals as Partial<Record<string, bigint>>)[asset] ?? 0n) : null;

/** What came in already for a link that asks for an amount. */
function useAlreadyPaid(to: Recipient | null): CameIn | 'unknown' | null {
  const [state, setState] = useState<{ of: string; is: CameIn | 'unknown' | null } | null>(null);
  const request = to?.request;
  const at = to?.address ?? '';
  useEffect(() => {
    if (!request || request.amount === null) return;
    const stop = new AbortController();
    void readAlreadyPaid(request, stop.signal)
      .catch(() => 'unknown' as const)
      .then((is) => !stop.signal.aborted && setState({ of: at, is }));
    return () => stop.abort();
  }, [request, at]);
  return state?.of === at ? state.is : null;
}

function Under({ funds, worth, most, code, lacks }: { funds: ReturnType<typeof useRead<SendNow | null>>; worth: number | null; most: bigint | null; code: string; lacks: string | null }) {
  const { format } = useCurrency();
  const { mask } = useHiddenAmounts();
  const { narrow, large } = useMeasures();
  const as = narrow && large ? 'small' : 'label';
  if (funds.is === 'failed') return <Trouble testID="send-trouble">{funds.message}</Trouble>;
  return (
    <>
      <View style={styles.under}>
        <Words as={as} muted style={styles.plain}>
          {worth === null ? '' : `≈ ${format(worth)}`}
        </Words>
        {funds.is === 'reading' ? (
          <Shape width={140} />
        ) : most === null ? null : (
          <Words as={as} muted num style={styles.plain} testID="send-available">
            {`${mask(rounded(most))} ${code} available`}
          </Words>
        )}
      </View>
      {lacks ? <Words as="detail" live style={styles.said}>{lacks}</Words> : null}
      {aboutFunds(funds).map((line) => <Words key={line} as="detail" muted style={styles.said}>{line}</Words>)}
    </>
  );
}

/** To whom: white, 60 high. */
function Whom({ to, who, onPress }: { to: Recipient | null; who: string | null; onPress: () => void }) {
  const { roomy, narrow, large } = useMeasures();
  return (
    <Press onPress={onPress} label={to ? `To ${who ? `${who}, ` : ''}${short(to.address)}` : 'To whom?'} hint="Choose who it is for" style={[styles.whom, !roomy && styles.closer]} testID="send-to">
      <Words muted>To</Words>
      <View style={styles.middle}>
        {to ? (
          <>
            {who ? <Words as="name" lines={1} style={styles.shrink}>{who}</Words> : null}
            <Words as="address" muted={!!who} lines={1} style={styles.short}>{short(to.address)}</Words>
          </>
        ) : (
          <Words muted lines={1}>{narrow && large ? 'Name or address' : 'Name, address or code'}</Words>
        )}
      </View>
      <Icon name="go" size={20} />
    </Press>
  );
}

/** What a link asks for, when it is not what is paid now, and whether it was paid before. */
function Wanted({ asked, to, already, pays }: { asked: Asked; to: Recipient | null; already: CameIn | 'unknown' | null; pays: { coin: Pick<Held, 'code' | 'issuer'>; amount: bigint } | null }) {
  const most = to?.request ? mostAtOnce(to.request) : null;
  const part = already && already !== 'unknown' && already.state === 'part' ? already : null;
  const paid = already && already !== 'unknown' && (already.state === 'paid' || already.state === 'over') ? already : null;
  const amount = asked.amount ? parseUnits(asked.amount) : null;
  const other = pays && ((asked.asset && coinKey(asked.asset) !== coinKey(pays.coin)) || (amount !== null && amount !== pays.amount));
  const note = to?.request?.note;
  const lines = [
    paid ? `This was paid already: ${sums(paid.totals)} came in.` : already === 'unknown' ? 'Veil could not check just now whether this was paid already.' : null,
    part ? `${sums(part.totals)} of it came in already.` : null,
    other ? `You were asked for ${amount === null ? asked.asset!.code : sum(amount, asked.asset?.code ?? 'XLM')}. This pays ${sum(pays.amount, pays.coin.code)}.` : null,
    most !== null && amount !== null && amount > most ? `While this is new, Veil pays at most ${sum(most, asked.asset?.code ?? 'XLM')} at a time, so you pay this in parts.` : null,
    note ? `For “${note}”` : null,
    to?.request?.noteDropped ? 'The note in this link is not shown. It is too long, or has characters that hide.' : null,
  ].filter((line): line is string => !!line);
  return lines.length ? (
    <View style={styles.wanted} accessibilityLiveRegion="polite">
      {lines.map((line) => (
        <Words key={line} as="detail">{line}</Words>
      ))}
    </View>
  ) : null;
}

/** The check, and in the same place what was sent. */
function Check({ quote, who, sent, full, at, link, asked, already, unknown, onChange, onMemo, have }: { quote: SendQuote; who: string | null; sent: boolean; /** More is said than fits beside a large figure. */ full: boolean; at: number; link: string | null; asked: Asked | null; already: CameIn | 'unknown' | null; unknown: boolean; onChange?: () => void; onMemo?: () => void; have: SendNow | null }) {
  const { small } = useMeasures();
  const { mask } = useHiddenAmounts();
  const { to, asset, amount, memo } = quote;
  const held = have?.coins.find((coin) => coinKey(coin) === coinKey(asset));
  const mainnet = quote.network === 'mainnet';
  // What one keeps is worked out; what one has now is read, after the payment.
  const left = sent ? (held ? held.account + held.wallet : null) : quote.keeps;
  return (
    <>
      <View style={styles.top}>
        <Words as="heading" style={[styles.heading, sent && styles.sentHeading]}>{sent ? (who ? `${who} has it` : 'It has arrived') : unknown ? 'Not known yet' : 'Check it'}</Words>
        {onChange && !sent ? <SmallButton label="Change it" outline onPress={onChange} testID="send-change" /> : null}
      </View>
      <Figure size={sent ? (small ? 148 : 228) : full ? 56 : small ? 96 : 152} unit={asset.code} testID="send-figure">
        {figure(amount)}
      </Figure>
      {sent ? (
        <Line name="To" value={who ? `${who} ${short(to.address)}` : short(to.address)} mono={!who} />
      ) : (
        <View>
          <Line name="To" value={who ?? kindOf(to)} />
          <Address label="To the address" style={styles.address} testID="send-address">
            {to.address}
          </Address>
          {/* Not at the end: most phones have no room for it there. */}
          {quote.note ? <Words as="detail" style={styles.note}>{quote.note}</Words> : null}
        </View>
      )}
      {to.behind && !sent ? <Line name={to.kind === 'numbered' && to.address.startsWith('W') ? 'The wallet it pays' : 'The account it pays'} value={short(to.behind)} mono /> : null}
      {to.request?.note ? <Line name="For" value={to.request.note} /> : null}
      {asset.issuer && !sent ? <Line name="Issued by" value={short(asset.issuer)} mono /> : null}
      {sent ? <Line name="When" value={when(at)} /> : <Line name="Network" value={mainnet ? 'Stellar Mainnet' : 'Stellar Testnet'} />}
      {to.kind === 'account' && (memo || !sent) ? <Line name="Memo" value={memo ? memo.text : onMemo ? 'Add one' : 'None'} onPress={sent ? undefined : onMemo} testID="send-memo" /> : null}
      <Line name="Network fee" value={quote.fee} />
      {left === null ? (
        <View style={styles.coming}>
          <Words muted>You have now</Words>
          <Shape width={120} />
        </View>
      ) : (
        <Line name={sent ? 'You have now' : 'You keep'} value={`${mask(rounded(left > 0n ? left : 0n))} ${asset.code}`} />
      )}
      {asked && !sent ? <Wanted asked={asked} to={null} already={already} pays={{ coin: asset, amount }} /> : null}
      <View style={styles.grow} />
      {sent ? (
        <View style={styles.ledger}>
          <LedgerLink link={link} />
        </View>
      ) : null}
    </>
  );
}

const kindOf = ({ kind, address }: Recipient): string => (kind === 'contract' ? 'A contract’s address' : kind === 'account' ? 'A Stellar account' : address.startsWith('W') ? 'A deposit address' : 'An address with a number');

const styles = StyleSheet.create({
  all: { flex: 1 },
  tight: { paddingTop: 10 },
  foot: { gap: 12 },
  top: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  under: { minHeight: 36, paddingVertical: 6, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12 },
  plain: { fontFamily: 'Inter_400Regular' },
  said: { paddingVertical: 6 },
  whom: { marginTop: 12, minHeight: 60, borderRadius: 60, backgroundColor: '#FFFFFF', flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 20, paddingRight: 20, paddingVertical: 6 },
  closer: { marginTop: 8 },
  middle: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  shrink: { flexShrink: 1 },
  short: { fontSize: 15 },
  wanted: { paddingTop: 10, gap: 4 },
  grow: { flexGrow: 1, minHeight: 4 },
  address: { paddingTop: 2, paddingBottom: 14 },
  note: { marginTop: -4, paddingBottom: 12 },
  // As wide as there is room: its words change in place.
  heading: { flex: 1 },
  sentHeading: { fontSize: 28, lineHeight: 34 },
  coming: { minHeight: 49, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  ledger: { flexDirection: 'row', justifyContent: 'center' },
  warn: { marginBottom: 10 },
  rise: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: 32, borderTopRightRadius: 32 },
});
