import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import type { Doing } from '../../services/act';
import { MOST_NOTE, costOf, linkProblem, makeLink, mostInLink, noteProblem, readLinks, type LinkCoin, type MadeLink } from '../../services/moneyLink';
import { allOf, canCome, canMove, coinKey, figure, formatUnits, parseUnits, readSend, rounded, type Held } from '../../services/send';
import { MOST_IN_LINK } from '../../lib/moneyLinkRules';
import { useDoing } from '../../services/useDoing';
import { useRead } from '../../services/useRead';
import { getUsdcIssuer } from '../../shared/lib/network';
import { ActionButton, Amount, Block, Button, Field, Figure, Hairline, Head, Keypad, Line, Pill, Screen, Shape, SmallButton, TextLink, Trouble, Words, amountRoom, sayBriefly, useMeasures } from '../kit';
import { QuietRow } from '../kit/MoveMoney';
import { CoinButton, CoinSheet } from './CoinSheet';
import { LittleCard } from './Little';
import { MoveFirst, missingFor, rowRoom, saidWhenMoved } from './MoveFirst';
import { Parts } from './Parts';
import { ShowLink } from './ShowLink';
import { useKeyless } from './useKeyless';
import { WALLET_NOT_READ, aboutFunds, linesRoom, onlyOnWebsite } from './words';

const NEW = 'No wallet yet';
const HAS = 'Has Veil';
/** What there is on the form beside the amount: from the head to the links one made, and from the keys to the button. */
const REST = 612;
/** The XLM that the parts leave for a move out of the wallet. */
const LEFT = 700_000n;

/** Money by link: how much, a check, and then the link. XLM and Circle's USDC, because everybody who opens one can use them. */
export function SendLink({ amount: first = '', asset: wanted }: { amount?: string; asset?: string }) {
  const router = useRouter();
  const { small, roomy, between, text } = useMeasures();
  const { doing, busy, told, clear } = useDoing<Doing<MadeLink>>();
  const [movedAt, setMovedAt] = useState(0);
  const funds = useRead(readSend, { every: 30_000, pause: busy });
  /** Money was moved, and what is missing now is known once the balance is read again. */
  const old = funds.is === 'ready' && funds.at < movedAt;
  const now = funds.is === 'ready' ? funds.value : null;
  const none = funds.is === 'ready' && !funds.value;
  const keyless = useKeyless(none);
  const [step, setStep] = useState<'form' | 'check'>('form');
  const [typed, setTyped] = useState(/^\d+(\.\d{1,7})?$/.test(first) ? first : '');
  const [picked, setPicked] = useState<LinkCoin | null>(wanted === 'USDC' || wanted === 'XLM' ? wanted : null);
  const [note, setNote] = useState('');
  const [who, setWho] = useState<typeof NEW | typeof HAS>(NEW);
  const [open, setOpen] = useState<'coin' | 'move' | null>(null);
  const [made, setMade] = useState<MadeLink | null>(null);

  const coins = (now?.coins ?? []).filter(({ code, issuer }) => !issuer || (code === 'USDC' && issuer === getUsdcIssuer()));
  const coin = coins.find(({ code }) => code === picked) ?? coins[0];
  const code: LinkCoin = coin?.code === 'USDC' ? 'USDC' : 'XLM';
  const amount = parseUnits(typed);
  const network = now?.network ?? 'testnet';
  const xlm = now?.coins[0];
  /** With the fee for one payment: what a link costs has its own in it. */
  const free = now ? now.coins[0].spending + now.fee : 0n;
  const forNew = who === NEW;
  const most = coin ? mostInLink(code, coin.issuer ? coin.spending : free, true, network) : null;
  const canUse = !!now && !now.walletShut;
  const missing = (is: boolean) => {
    const { start, kept, fee } = costOf(code, is, network);
    return now && coin && amount ? missingFor(now, coin, amount, start + kept + fee, free) : null;
  };
  /** For somebody new, or when there is not the XLM for that, for somebody with Veil: a link of USDC takes less then, one of XLM more. */
  const lacks = code === 'USDC' && missing(true)?.is === 'xlm' ? missing(false) : missing(true);
  const comes = (one: Held | undefined) => (now && one ? canCome(now, one) : 0n);
  /** So much is in neither place. */
  const nowhere = lacks?.is === 'coin' || lacks?.is === 'xlm';
  const tooMuch = !!coin && !!amount && amount > coin.spending + comes(coin);
  const elsewhere = nowhere && now ? onlyOnWebsite(now, lacks.is === 'xlm' ? xlm : coin) : null;
  /** XLM has to come in first, and nothing is moved before that. */
  const comesIn = lacks?.is === 'xlm' && !tooMuch && !!now?.walletRead && !elsewhere;
  const inWallet = coin && !comesIn && canUse && canMove(coin) ? coin.wallet : 0n;
  /** Not possible for anybody, so there is nothing to check, and nothing is moved for it. */
  const never = !coin || !amount ? null : nowhere && !now?.walletRead ? WALLET_NOT_READ : tooMuch ? 'More than you have' : lacks?.is === 'xlm' ? `It needs ${formatUnits(lacks.needs)} XLM too` : linkProblem({ coin: code, amount, forNew: code === 'XLM', free: free + comes(xlm), network });
  const move = !never && lacks?.is === 'move' ? lacks : null;
  const about = aboutFunds(funds);
  const { size, short } = amountRoom(between, REST + (comesIn || inWallet > 0n ? rowRoom(text) : 0) + linesRoom(about, text), 152);

  // One whose answer got lost stands in the list as soon as the ledger has it.
  const lost = doing?.is === 'unknown';
  useEffect(() => {
    if (!lost) return;
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const last = (await readLinks().catch(() => null))?.links.find(({ at }) => at !== null);
      if (!here) return;
      if (last && last.is === 'did-not') told({ is: 'refused', message: 'It did not go through, and nothing left your account. You can make it again.' });
      else if (last && last.is !== 'sent') router.replace('/claim-links' as never);
      else timer = setTimeout(() => void ask(), 4_000);
    };
    void ask();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [lost, told, router]);

  const back = useCallback(() => {
    if (busy) return sayBriefly('It is on its way. One moment.');
    if (step === 'check' && !made) {
      clear();
      setStep('form');
    } else if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [busy, step, made, clear, router]);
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

  const making = useRef(false);
  const make = async () => {
    if (!now || !coin || amount === null || making.current) return;
    making.current = true;
    const ended = await makeLink({ network: now.network, account: now.account, coin: code, amount, note, forNew }, told);
    if (ended.is === 'sent') setMade(ended.value);
    else making.current = false;
  };

  if (made) return <ShowLink link={made} onBack={back} />;

  if (step === 'check' && now && coin && amount !== null) {
    const wrong = noteProblem(note);
    const cost = costOf(code, forNew, network);
    const problem = linkProblem({ coin: code, amount, forNew, free, network });
    const orHas = forNew && !linkProblem({ coin: code, amount, forNew: false, free, network });
    const why = wrong ?? (problem ? `${problem}.${orHas ? ` Put more XLM in, or choose “${HAS}”.` : ''}` : null);
    const start = formatUnits(cost.start);
    return (
      <Screen testID="send-link-check" keyboard head={<Head title="Money link" beside={<LittleCard />} onBack={back} />} footOn="sand" foot={<ActionButton label="Make it with your passkey" words={{ sending: 'Making it' }} doing={doing} why={why} onPress={() => void make()} testID="send-submit" />}>
        <Block on="sand" style={small && styles.tight}>
          <View style={styles.top}>
            <Words as="heading">Check it</Words>
            {busy ? null : <SmallButton label="Change it" outline onPress={back} />}
          </View>
          <Figure size={small ? 96 : 152} unit={code}>
            {figure(amount)}
          </Figure>
          <Words as="label" style={styles.label}>Whoever opens it</Words>
          <Pill options={[NEW, HAS] as const} value={who} onChange={setWho} label="Does whoever opens it have a wallet" names={{ [NEW]: 'They have no wallet yet', [HAS]: 'They have a Veil wallet' }} disabled={busy} fill testID="send-link-who" />
          <Words style={styles.start} testID="send-link-start">
            {forNew
              ? `The ${start} XLM opens an account for somebody who has none. Whoever takes the link keeps it.`
              : `Only for somebody whose Veil has some XLM in it already. Not sure? Choose “${NEW}”. The ${start} XLM is for fees, and whoever takes the link keeps it.`}
          </Words>
          <Line name="Goes with it" value={forNew ? `${start} XLM, to start with` : `${start} XLM`} testID="send-link-goes-with" />
          {cost.kept > 0n ? <Line name="Kept while it waits" value={`${formatUnits(cost.kept)} XLM, comes back`} testID="send-link-kept" /> : null}
          <Line name="Network fee, at most" value={`${formatUnits(cost.fee)} XLM`} />
          <Hairline />
          <Field label="A note, if you like" placeholder="A note, if you like" value={note} onChange={setNote} trouble={note ? wrong : null} input={{ maxLength: MOST_NOTE + 10 }} testID="send-link-note" style={styles.note} />
          <Words testID="send-link-warning">Anyone with this link can take the money. The first one gets it.</Words>
          <Words style={styles.words} testID="send-link-back">Until then you can take it back at any time.</Words>
        </Block>
      </Screen>
    );
  }

  const moves = move?.coin ?? coin;
  const label = keyless ? 'Sign in with your passkey first' : none ? 'Open or make a wallet first' : funds.is === 'failed' ? 'Try again' : !now || old ? 'Reading your balance' : amount === null || amount === 0n ? 'Type an amount' : move ? 'Move it first' : (never ?? 'Check it');
  return (
    <>
      <Screen
        testID="send-screen"
        head={<Head title="Money link" beside={<LittleCard />} onBack={back} />}
        footOn="sand"
        keys={<Keypad value={typed} onChange={setTyped} />}
        foot={
          <Button
            label={label}
            busy={funds.is === 'reading' || old}
            disabled={!none && funds.is !== 'failed' && (!now || !amount || (!move && !!never))}
            onPress={() => {
              if (keyless) return router.push('/login');
              if (none) return router.replace('/');
              if (funds.is === 'failed') return funds.again();
              if (move) return setOpen('move');
              setStep('check');
            }}
            testID="send-link-next"
          />
        }
      >
        <Block on="sand" style={!roomy && styles.tightest}>
          <View style={styles.top}>
            <Words as="label">Amount</Words>
            <CoinButton code={code} label="You send" onPress={now && coins.length > 1 ? () => setOpen('coin') : undefined} testID="send-coin" />
          </View>
          <Amount unit={code} size={size} testID="send-amount">
            {typed}
          </Amount>
          <Hairline />
          <View style={styles.under}>
            {funds.is === 'reading' ? <Shape width={140} /> : most !== null ? <Words as="label" muted num style={styles.plain}>{`${rounded(most)} ${code} available`}</Words> : null}
          </View>
          {about.map((line) => <Words key={line} as="detail" muted style={styles.said}>{line}</Words>)}
          {elsewhere ? <Words as="detail" muted style={styles.said}>{elsewhere}</Words> : null}
          {/* On a small phone these make room for the rest, once something is typed. */}
          {funds.is === 'failed' ? <Trouble>{funds.message}</Trouble> : short && typed ? null : <Parts most={most && code === 'XLM' ? (most > LEFT ? most - LEFT : 0n) : most} onPick={(part) => setTyped((parseUnits(part) ?? 0n) > MOST_IN_LINK[code] ? formatUnits(MOST_IN_LINK[code]) : part)} />}
          <Words as="detail" style={styles.words}>For somebody who has no wallet yet. They open the link, and the money is theirs.</Words>
          {inWallet > 0n ? <QuietRow words={`${rounded(inWallet)} ${code} more is in your wallet`} action="Move it" onPress={() => setOpen('move')} /> : null}
          {comesIn ? <QuietRow words="Put more XLM in first" action="Receive" onPress={() => router.push('/receive')} /> : null}
          <TextLink label="Links you made" onPress={() => router.push('/claim-links' as never)} testID="send-open-claim-links" />
        </Block>
      </Screen>
      <CoinSheet visible={open === 'coin'} onClose={() => setOpen(null)} title="What do you send?" coins={coins.map((held) => ({ ...held, has: allOf(now!, held) }))} picked={coin ? coinKey(coin) : null} onPick={(key) => { setPicked(key.startsWith('USDC') ? 'USDC' : 'XLM'); setOpen(null); }} />
      {now && moves && canMove(moves) ? (
        <MoveFirst
          visible={open === 'move'}
          onClose={() => setOpen(null)}
          ticket={now}
          coin={moves.code}
          move={move?.units ?? moves.wallet}
          why={moves === coin ? 'Your wallet’s contract holds it, and a link is made from your spending account.' : 'A link needs XLM beside the money, and your wallet’s contract holds it.'}
          onMoved={() => {
            setOpen(null);
            setMovedAt(Date.now());
            funds.again();
            sayBriefly(saidWhenMoved(move, 'It is moved, and ready to send.'));
          }}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  tight: { paddingTop: 10 },
  tightest: { paddingTop: 10, paddingBottom: 0 },
  top: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  under: { minHeight: 36, paddingVertical: 6, alignItems: 'flex-end', justifyContent: 'center' },
  plain: { fontFamily: 'Inter_400Regular' },
  said: { paddingVertical: 6 },
  words: { paddingTop: 12 },
  start: { paddingTop: 12, paddingBottom: 12 },
  label: { paddingTop: 10, paddingBottom: 10 },
  note: { marginTop: 14, marginBottom: 14 },
});
