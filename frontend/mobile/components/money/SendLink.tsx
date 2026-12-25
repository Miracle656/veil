import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Share, StyleSheet, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useRouter } from 'expo-router';

import type { Doing } from '../../services/act';
import {
  BEARER_LINK_WARNING,
  DEFAULT_LINK_EXPIRY_SECONDS,
  LINK_EXPIRY_OPTIONS,
  LINK_RESERVE,
  MAX_CLAIM_LINK_NOTE_LENGTH,
  ONE_TIME_SHARE_WARNING,
  RECLAIM_DEVICE_KEY_WARNING,
  linkWasShown,
  makeLink,
  newOrderId,
  validateClaimLinkNote,
  waitingLink,
  type MadeLink,
} from '../../services/moneyLink';
import { canMove, coinKey, figure, formatUnits, parseUnits, readSend, rounded } from '../../services/send';
import { useDoing } from '../../services/useDoing';
import { useRead } from '../../services/useRead';
import { ActionButton, Amount, Block, Button, Code, Field, Figure, Hairline, Head, Keypad, Line, Note, Pair, Pill, Screen, Shape, SmallButton, TextLink, Trouble, Words, sayBriefly, useMeasures } from '../kit';
import { QuietRow } from '../kit/MoveMoney';
import { CoinButton, CoinSheet } from './CoinSheet';
import { LittleCard } from './Little';
import { MoveFirst } from './MoveFirst';
import { Parts } from './Parts';
import { useKeyless } from './useKeyless';

const TIMES = LINK_EXPIRY_OPTIONS.map(({ id }) => id);
const TIME_NAMES: Record<string, string> = { '1h': 'an hour', '24h': 'a day', '7d': '7 days', '30d': '30 days' };

/** Money by link: how much, a check, and then the link, to be shared here and now. */
export function SendLink({ amount: first = '' }: { amount?: string }) {
  const router = useRouter();
  const { small } = useMeasures();
  const { doing, busy, told, clear } = useDoing<Doing<MadeLink>>();
  const funds = useRead(readSend, { every: 30_000, pause: busy });
  const now = funds.is === 'ready' ? funds.value : null;
  const none = funds.is === 'ready' && !funds.value;
  const keyless = useKeyless(none);
  const [step, setStep] = useState<'form' | 'check'>('form');
  const [typed, setTyped] = useState(/^\d+(\.\d{1,7})?$/.test(first) ? first : '');
  const [picked, setPicked] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [time, setTime] = useState<string>(LINK_EXPIRY_OPTIONS.find(({ seconds }) => seconds === DEFAULT_LINK_EXPIRY_SECONDS)!.id);
  const [open, setOpen] = useState<'coin' | 'move' | null>(null);
  const [order, setOrder] = useState(newOrderId);
  const [made, setMade] = useState<MadeLink | null>(null);
  /** One of before that was never shared, and whose time is over. */
  const [unshared, setUnshared] = useState<MadeLink | null>(null);

  const coin = now ? (now.coins.find((held) => coinKey(held) === picked) ?? now.coins[0]) : undefined;
  const code = coin?.code ?? 'XLM';
  const amount = parseUnits(typed);
  // The network keeps 1 XLM while the link waits, and gives it back.
  const xlm = now?.coins[0].spending ?? 0n;
  const most = !coin ? null : coin.issuer ? coin.spending : coin.spending > LINK_RESERVE ? coin.spending - LINK_RESERVE : 0n;
  const inWallet = coin && now && !now.walletShut && canMove(coin) ? coin.wallet : 0n;
  const over = most !== null && amount !== null && amount > most;
  const move = over && amount - most <= inWallet;
  const noReserve = !!coin?.issuer && xlm < LINK_RESERVE;

  // One that was sent and not shared yet: its answer got lost, or the app was closed. It is shown before another is made.
  const lost = doing?.is === 'unknown';
  useEffect(() => {
    if (made || busy) return;
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const found = await waitingLink();
      if (!here) return;
      setUnshared(found.is === 'over' ? found.made : null);
      if (found.is === 'made') setMade(found.made);
      else if (found.is === 'not-yet') timer = setTimeout(() => void ask(), 4_000);
      else if (lost) told({ is: 'refused', message: 'It did not go through, and nothing left your account. You can make it again.' });
    };
    void ask();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [lost, made, busy, told]);

  const back = useCallback(() => {
    if (busy) return sayBriefly('It is on its way. One moment.');
    if (made) void linkWasShown(made);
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
    const seconds = LINK_EXPIRY_OPTIONS.find(({ id }) => id === time)!.seconds;
    const ended = await makeLink({ network: now.network, account: now.account, id: order, asset: { code: coin.code, issuer: coin.issuer }, amount, note, seconds }, told);
    if (ended.is === 'sent') setMade(ended.value);
    else making.current = false;
  };

  if (made) {
    const share = async () => {
      const shared = await Share.share({ message: made.claimUrl, title: `${made.amount} ${made.assetCode} on Veil` }).catch(() => null);
      if (shared?.action === Share.sharedAction) void linkWasShown(made);
    };
    const copy = async () => {
      await Clipboard.setStringAsync(made.claimUrl);
      void linkWasShown(made);
      sayBriefly('The link is copied.');
    };
    return (
      <Screen testID="send-link-done" head={<Head title="Money link" onBack={back} />} footOn="teal" foot={<Pair><Button label="Copy it" icon="copy" outline onPress={() => void copy()} testID="send-link-copy" /><Button label="Share it" icon="share" onPress={() => void share()} testID="send-link-share" /></Pair>}>
        <Block on="teal">
          <Words as="heading">{BEARER_LINK_WARNING.replace(' it.', '\u00A0it.')}</Words>
          <Figure size={small ? 80 : 120} unit={made.assetCode}>
            {made.amount}
          </Figure>
          <Code size={small ? 176 : 224} label="QR code of the link" style={styles.code} testID="send-link-qr">
            {made.claimUrl}
          </Code>
          <Words testID="send-link-once">{ONE_TIME_SHARE_WARNING}</Words>
          <TextLink label="See all your links" onPress={() => router.push('/claim-links' as never)} />
        </Block>
      </Screen>
    );
  }

  if (step === 'check' && now && coin && amount !== null) {
    const wrong = validateClaimLinkNote(note);
    return (
      <Screen testID="send-link-check" keyboard head={<Head title="Money link" beside={<LittleCard />} onBack={back} />} footOn="sand" foot={<ActionButton label="Make it with your passkey" words={{ sending: 'Making it' }} doing={doing} why={wrong} onPress={() => void make()} testID="send-submit" />}>
        <Block on="sand" style={small && styles.tight}>
          <View style={styles.top}>
            <Words as="heading">Check it</Words>
            {busy ? null : <SmallButton label="Change it" outline onPress={back} />}
          </View>
          <Figure size={small ? 96 : 152} unit={code}>
            {figure(amount)}
          </Figure>
          <Line name="Kept while it waits" value={`${formatUnits(LINK_RESERVE)} XLM, comes back`} testID="send-link-reserve" />
          <Line name="Network fee" value={`${formatUnits(now.fee)} XLM`} />
          <Hairline />
          <Words as="label" style={styles.label}>
            {`You can take it back after ${TIME_NAMES[time]}`}
          </Words>
          <Pill options={TIMES} value={time as (typeof TIMES)[number]} onChange={setTime} label="When you can take it back" names={TIME_NAMES} fill />
          <Field label="A note, if you like" placeholder="A note, if you like" value={note} onChange={setNote} trouble={note ? wrong : null} input={{ maxLength: MAX_CLAIM_LINK_NOTE_LENGTH + 10 }} testID="send-link-note" style={styles.note} />
          <Words testID="send-link-warning">{BEARER_LINK_WARNING}</Words>
          <Words as="detail" muted style={styles.said} testID="send-link-key">
            {RECLAIM_DEVICE_KEY_WARNING}
          </Words>
        </Block>
      </Screen>
    );
  }

  const label = keyless ? 'Sign in with your passkey first' : none ? 'Open or make a wallet first' : !now ? 'Reading your balance' : amount === null ? 'Type an amount' : move ? 'Move it first' : over ? 'More than you have' : noReserve ? 'It needs 1 XLM too' : 'Check it';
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
            busy={funds.is === 'reading'}
            disabled={!none && (!now || amount === null || (over && !move) || noReserve)}
            onPress={() => {
              if (keyless) return router.push('/login');
              if (none) return router.replace('/');
              if (move) return setOpen('move');
              setOrder(newOrderId());
              setStep('check');
            }}
            testID="send-link-next"
          />
        }
      >
        <Block on="sand" style={small && styles.tight}>
          <View style={styles.top}>
            <Words as="label">Amount</Words>
            <CoinButton code={code} label="You send" onPress={now && now.coins.length > 1 ? () => setOpen('coin') : undefined} testID="send-coin" />
          </View>
          <Amount unit={code} size={small ? 60 : undefined} testID="send-amount">
            {typed}
          </Amount>
          <Hairline />
          <View style={styles.under}>
            {funds.is === 'reading' ? <Shape width={140} /> : most !== null ? <Words as="label" muted num style={styles.plain}>{`${rounded(most)} ${code} available`}</Words> : null}
          </View>
          {funds.is === 'failed' ? <Trouble again={funds.again}>{funds.message}</Trouble> : <Parts most={most} onPick={setTyped} />}
          {unshared ? (
            <Note style={styles.words} testID="send-link-over">{`Your link for ${unshared.amount} ${unshared.assetCode} was never shared, and its time is over. Take the money back under Links you made.`}</Note>
          ) : null}
          <Words as="detail" style={styles.words}>For somebody who has no wallet yet. They open the link, and the money is theirs.</Words>
          {inWallet > 0n ? <QuietRow words={`${rounded(inWallet)} ${code} more is in your wallet`} action="Move it" onPress={() => setOpen('move')} /> : null}
          <TextLink label="Links you made" onPress={() => router.push('/claim-links' as never)} testID="send-open-claim-links" />
          <View style={styles.grow} />
        </Block>
      </Screen>
      <CoinSheet visible={open === 'coin'} onClose={() => setOpen(null)} title="What do you send?" coins={(now?.coins ?? []).map((held) => ({ ...held, has: rounded(held.account + held.wallet) }))} picked={coin ? coinKey(coin) : null} onPick={(key) => { setPicked(key); setOpen(null); }} />
      {now && coin && canMove(coin) ? (
        <MoveFirst
          visible={open === 'move'}
          onClose={() => setOpen(null)}
          ticket={now}
          coin={coin.code}
          move={move && amount !== null && most !== null ? amount - most : coin.wallet}
          has={coin.spending}
          why="Your wallet’s contract holds it, and a link is made from your spending account."
          onMoved={() => {
            setOpen(null);
            funds.again();
            sayBriefly('It is moved, and ready to send.');
          }}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  tight: { paddingTop: 10 },
  top: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  under: { minHeight: 36, paddingVertical: 6, alignItems: 'flex-end', justifyContent: 'center' },
  plain: { fontFamily: 'Inter_400Regular' },
  words: { paddingTop: 12 },
  grow: { flexGrow: 1, minHeight: 4 },
  code: { marginTop: 6, marginBottom: 16 },
  label: { paddingTop: 14, paddingBottom: 10 },
  note: { marginTop: 14, marginBottom: 14 },
  said: { paddingTop: 6 },
});
