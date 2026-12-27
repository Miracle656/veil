/**
 * Veil names — buy one from the phone.
 *
 * The app can *send* to a name already (`lib/federation.ts`); this is where one
 * is taken.
 *
 * A name the user already holds is shown first, with the address it resolves
 * to. Opening on a bare claim form told the holder of a name they had none.
 *
 * The lookup is debounced and sequence-guarded: a slow answer for an earlier
 * keystroke must never overwrite the answer for what is on screen now, or the
 * field ends up saying "available" about a name the user has edited away from.
 *
 * Three states kept apart, as on web:
 *
 *   1. Taken, free, and "could not ask". `unknown` is never rendered as
 *      available — saying a name is free when nothing can grant it is how
 *      somebody pays for nothing.
 *   2. The local price and the chain's price. The local one prices a name as it
 *      is typed; the chain's is what will be charged, and that is the number on
 *      the button.
 *   3. Short of USDC, and could not read the balance. Only a balance that was
 *      read can say somebody is short.
 *
 * Either of the user's two accounts can pay, and the name is that account's
 * afterwards (`services/takeName.ts`).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { ActionButton, Address, Block, Button, Field, Figure, Hairline, Head, Line, Note, Pill, Screen, TextLink, useMeasures, Words } from '../components/kit';
import { RealMoneyOnly, State, StepFigure } from '../components/naira/parts';
import { useWallet } from '../components/WalletProvider';
import { type OwnAddresses, getOwnAddresses } from '../lib/ownAddresses';
import {
  type OwnedName,
  formatNameDate,
  loadOwnedNames,
  rememberOwnName,
} from '../lib/ownedNames';
import { formatUsdc, namesContractId } from '../lib/veilIans';
import type { Doing } from '../services/act';
import { orderNoted, settleOrder } from '../services/orderPay';
import { rounded } from '../services/send';
import { buyerOf, readNameMoney, takeName, tooLittle } from '../services/takeName';
import { useDoing } from '../services/useDoing';
import { useRead } from '../services/useRead';
import { LOOK_LIMIT_MS, withTimeLimit } from '../shared/lib/txUnconfirmed';
import {
  MAX_NAME_LENGTH,
  MAX_TERM_YEARS,
  MIN_NAME_LENGTH,
  MIN_TERM_YEARS,
  SUFFIX,
  VALIDATION_MESSAGES,
  type NameState,
  nameState,
  normalizeName,
  pricePerYear,
  quoteFromChain,
  validateName,
} from '../lib/names';

/** A name, and what it cost for how long. */
type Bought = { name: string; paid?: { price: bigint; years: number } };

export default function NamesScreen() {
  const router = useRouter();
  const { small } = useMeasures();
  const { wallet } = useWallet();

  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  // The spending account (`G…`). A name that it paid for is held there, and it
  // is still this user's name.
  const [spendingAddress, setSpendingAddress] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [years, setYears] = useState(MIN_TERM_YEARS);
  const [state, setState] = useState<NameState | null>(null);
  const [checking, setChecking] = useState(false);
  const [quote, setQuote] = useState<bigint | null>(null);
  /** Counts the times that a name could not be had: then what is typed now is looked up again. */
  const [asked, setAsked] = useState(0);

  const registryId = useMemo(() => namesContractId(), []);
  const { doing, busy, told } = useDoing<Doing>();
  const purse = useRead(registryId ? readNameMoney : null, { every: 30_000, pause: busy });
  /** What there is to pay with. Undefined until it is read, null when this phone has no spending account. */
  const money = purse.is === 'ready' ? purse.value : undefined;
  /** What stopped the last one, and for which name: another can have been typed since. */
  const [stopped, setStopped] = useState<{ name: string; why: string } | null>(null);
  /** The name that is theirs now, and what they paid, when that is known. */
  const [bought, setBought] = useState<Bought | null>(null);
  /** The one that was pressed last. */
  const pressed = useRef<Bought | null>(null);
  /** The name that was sent for and not confirmed: no other is offered until it is known. */
  const [doubt, setDoubt] = useState<string | null>(null);

  // Names already held by either account, each proved against the registry.
  const [owned, setOwned] = useState<OwnedName[]>([]);
  // True when that could not be fully read: an empty list then means "could
  // not check", not "you hold no name".
  const [ownedUnchecked, setOwnedUnchecked] = useState(false);
  const ownedRef = useRef<OwnedName[]>([]);

  const seq = useRef(0);

  const refreshOwned = useCallback(async (own: OwnAddresses) => {
    const result = await loadOwnedNames(own);
    ownedRef.current = result.names;
    setOwned(result.names);
    setOwnedUnchecked(!result.complete);
  }, []);

  useEffect(() => {
    void getOwnAddresses().then((own) => {
      setWalletAddress(own.wallet);
      setSpendingAddress(own.spending);
      void refreshOwned(own);
    });
  }, [refreshOwned]);

  // One that was sent and not confirmed, here or before the app was closed.
  useEffect(() => {
    if (!registryId) return;
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const found = await settleOrder('name').catch(() => null);
      if (!here) return;
      if (found?.is === 'went-through') {
        await rememberOwnName(found.orderId);
        await orderNoted('name', found.hash).catch(() => undefined);
        if (!here) return;
        setBought(pressed.current?.name === found.orderId ? pressed.current : { name: found.orderId });
        return setDoubt(null);
      }
      if (found?.is === 'not-yet') setDoubt(found.orderId);
      if (!doubt) return;
      if (found?.is === 'did-not') {
        setStopped({ name: doubt, why: 'It did not go through, so you did not pay for it. You can take it again.' });
        setAsked((times) => times + 1);
      }
      if (found?.is === 'did-not' || found?.is === 'nothing') return setDoubt(null);
      timer = setTimeout(() => void ask(), 4_000);
    };
    void ask();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [doubt, registryId]);

  const name = useMemo(() => normalizeName(query), [query]);
  const problem = useMemo(() => validateName(query), [query]);
  const shapeOk = name.length >= MIN_NAME_LENGTH && problem === null;

  useEffect(() => {
    if (!shapeOk || !registryId) {
      setState(null);
      setQuote(null);
      return;
    }
    setChecking(true);

    const mine = ++seq.current;
    const timer = setTimeout(() => {
      const look = Promise.all([
        // Both accounts: a name is on the one that paid for it.
        nameState(name, [walletAddress ?? '', spendingAddress ?? '']),
        quoteFromChain(name, years),
      ]);
      void withTimeLimit(look, LOOK_LIMIT_MS).catch(() => ['unknown', null] as const).then(([s, q]) => {
        // A slow answer for an earlier keystroke must not overwrite what is on
        // screen now.
        if (mine !== seq.current) return;
        setState(s);
        setQuote(q);
        setChecking(false);
        // The registry just said this name is theirs. If the list above did
        // not have it (registered somewhere its history does not reach),
        // it does from now on.
        if (s === 'yours' && !ownedRef.current.some((o) => o.name === name)) {
          void rememberOwnName(name).then(() =>
            refreshOwned({ wallet: walletAddress, spending: spendingAddress })
          );
        }
      });
    }, 350);

    return () => clearTimeout(timer);
  }, [name, years, shapeOk, registryId, walletAddress, spendingAddress, refreshOwned, asked]);

  const chargeText = quote !== null ? formatUsdc(quote) : null;
  // While it is looked up, what is known is still about the last name and time.
  const free = shapeOk && !checking && state === 'available';
  const short = money && quote !== null ? tooLittle(money, quote) : null;
  const buyer = money && quote !== null && !short ? buyerOf(money.buyers, quote) : null;

  const handleBuy = async () => {
    if (!money || !buyer || quote === null) return;
    setStopped(null);
    const { network, account } = money;
    const taking = { name, paid: { price: quote, years } };
    pressed.current = taking;
    const ended = await takeName({ network, account, buyer, name, years, price: quote }, wallet.deploy, told);
    if (ended.is === 'cancelled') return;
    if (ended.is === 'unknown') return setDoubt(name);
    if (ended.is === 'refused') {
      setStopped({ name, why: ended.message });
      return setAsked((times) => times + 1);
    }
    setBought(taking);
    await rememberOwnName(name);
    void refreshOwned({ wallet: walletAddress, spending: spendingAddress });
  };

  const leave = () => (router.canGoBack?.() ? router.back() : router.replace('/'));

  if (!registryId) {
    return (
      <RealMoneyOnly title="Veil name" shout="Names live on the main network" testID="names-real-money">
        A Veil name is an address one can say, like ada*useveilapp.xyz. It is taken on the main network, with real money.
      </RealMoneyOnly>
    );
  }

  if (doubt) {
    return (
      <State
        title="Veil name"
        onBack={leave}
        testID="names-doubt"
        shout="Not known yet"
        words={`Your payment for ${doubt}${SUFFIX} was sent, and nobody has confirmed it yet. Do not take a name again: Veil keeps asking.`}
        foot={<Button label="Back to Home" onPress={leave} testID="names-home" />}
      >
        <Words as="detail" muted>You can close the app. Veil asks again when you come back to this page.</Words>
      </State>
    );
  }

  if (bought) {
    return (
      <Screen
        key="bought"
        head={<Head title="Veil name" onBack={leave} />}
        footOn="teal"
        foot={<Button label="Done" onPress={leave} testID="names-done" />}
      >
        <Block on="teal" testID="names-bought">
          <View style={styles.top}>
            <Words as="heading" live style={[styles.ended, styles.grow]}>It is yours</Words>
          </View>
          <StepFigure>{bought.name.toUpperCase()}</StepFigure>
          <Words style={styles.above}>{`Whoever pays you from Veil or Lobstr can type ${bought.name}${SUFFIX} instead of 56 letters.`}</Words>
          {bought.paid ? (
            <View style={styles.above}>
              <Line name="You paid" value={`${formatUsdc(bought.paid.price)} USDC`} />
              <Line name="For" value={bought.paid.years === 1 ? '1 year' : `${bought.paid.years} years`} />
            </View>
          ) : null}
          <TextLink label="See the Veil-ians" onPress={() => router.push('/veil-ians')} testID="names-to-veil-ians" />
        </Block>
      </Screen>
    );
  }

  const says = !shapeOk
    ? null
    : checking || state === null
      ? 'Looking it up'
      : state === 'available'
        ? `${name}${SUFFIX} is free.`
        : state === 'yours'
          ? 'You hold this name already.'
          : state === 'taken'
            ? 'Somebody holds this name already.'
            : state === 'in_recovery'
              ? 'Its time is over, and for now only the person who had it can take it again.'
              : state === 'reserved'
                ? 'Veil keeps this name back, so nobody can take it.'
                : 'Veil could not ask whether it is free. That does not mean that it is.';
  const why = !walletAddress
    ? 'There is no wallet on this phone to take a name for.'
    : purse.is === 'failed'
      ? purse.message
      : money === null
        ? 'This phone has no spending account, so nothing can be paid from here.'
        : short;
  const label =
    name.length < MIN_NAME_LENGTH
      ? 'Type a name'
      : checking
        ? 'Looking it up'
        : !free
          ? 'It cannot be taken'
          : !chargeText
            ? 'Asking for the price'
            : short
              ? 'Not enough USDC'
              : purse.is === 'reading'
                ? 'Reading your balance'
                : `Take it for ${chargeText} USDC`;

  return (
    <Screen
      key="form"
      testID="names-screen"
      keyboard
      head={<Head title="Veil name" />}
      footOn="sand"
      foot={
        <View style={styles.foot}>
          {stopped ? <Note tone="bad" testID="names-error">{stopped.name === name ? stopped.why : `${stopped.name}${SUFFIX}: ${stopped.why}`}</Note> : null}
          <ActionButton quiet label={label} doing={busy ? doing : null} why={free ? why : null} disabled={!free || !buyer} onPress={() => void handleBuy()} testID="names-take" />
        </View>
      }
    >
      <Block on="sand">
        {owned.map((o) => (
          <View key={o.name} style={styles.held} testID={`names-owned-${o.name}`}>
            <Words as="detail" muted>You hold</Words>
            <Figure size={small ? 56 : 72}>{o.name.toUpperCase()}</Figure>
            <Words selectable>{`${o.name}${SUFFIX}`}</Words>
            <Words as="detail" muted>
              {`${o.expiresAt !== null ? `Yours until ${formatNameDate(o.expiresAt)}. ` : ''}What is sent to it comes into your ${o.account === 'spending' ? 'spending account' : 'wallet'}, at this address:`}
            </Words>
            <Address label="The address it stands for">{o.pointsAt}</Address>
            <Hairline style={styles.above} />
          </View>
        ))}
        {owned.length === 0 && ownedUnchecked ? (
          <Note style={styles.held} testID="names-owned-unchecked">Veil could not ask which names you hold already. Type one to look it up.</Note>
        ) : null}

        <View style={styles.top}>
          <Words as="heading" style={styles.grow}>{owned.length ? 'Another name' : 'Which name?'}</Words>
        </View>
        {owned.length ? null : <Words>People type it to pay you, instead of the 56 letters of your address.</Words>}
        <Field
          label="The name you want"
          placeholder="ada"
          value={query}
          onChange={(next) => {
            setQuery(next);
            setStopped(null);
          }}
          input={{ maxLength: MAX_NAME_LENGTH }}
          after={<Words as="label" muted lines={1} style={styles.suffix}>{SUFFIX}</Words>}
          trouble={problem ? VALIDATION_MESSAGES[problem] : null}
          style={styles.field}
          testID="names-field"
        />
        {!problem && says ? <Words live as="label" testID="names-state">{says}</Words> : null}

        <View style={styles.term}>
          <Words as="label" style={styles.grow}>For how long?</Words>
          <Words as="label" num>{years === 1 ? '1 year' : `${years} years`}</Words>
        </View>
        <Pill
          fill
          options={TERMS}
          value={String(years)}
          onChange={(next) => {
            setYears(Number(next));
            setStopped(null);
          }}
          names={Object.fromEntries(TERMS.map((n) => [n, n === '1' ? '1 year' : `${n} years`]))}
          label="For how long"
          testID="names-years"
        />
        {/* A name that cannot be had has no price. */}
        {free && chargeText ? (
          <View style={styles.above}>
            <StepFigure unit="USDC" testID="names-price">{chargeText}</StepFigure>
            {years > 1 ? <Line name="A year" value={`${pricePerYear(name.length)} USDC`} /> : null}
            <Line name="Network fee" value={buyer?.first ? 'Usually about 0.2 XLM, this once' : 'Usually about 0.1 XLM'} />
            {buyer && buyer.usdc !== null ? <Line name={buyer.payer === 'wallet' ? 'In your wallet' : 'In your spending account'} value={`${rounded(buyer.usdc)} USDC`} testID="names-has" /> : null}
            {buyer?.first ? <Words as="detail" muted>This first payment links your wallet to this app for good. The website can then no longer move what is in the wallet.</Words> : null}
          </View>
        ) : null}
        {free && quote === null ? <Words as="detail" muted live>Veil could not read the price just now, so it cannot be taken yet.</Words> : null}
        <Words as="detail" muted style={styles.above}>A name is rented. When its time is over, it no longer leads to you.</Words>
      </Block>
    </Screen>
  );
}

const TERMS = Array.from({ length: MAX_TERM_YEARS }, (_, i) => String(i + MIN_TERM_YEARS));

const styles = StyleSheet.create({
  foot: { gap: 12 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
  ended: { fontSize: 28, lineHeight: 34 },
  held: { marginBottom: 16, gap: 4 },
  above: { marginTop: 12 },
  field: { marginTop: 10, marginBottom: 8 },
  suffix: { marginRight: 8 },
  term: { flexDirection: 'row', alignItems: 'center', minHeight: 48, marginTop: 8 },
  grow: { flex: 1 },
});
