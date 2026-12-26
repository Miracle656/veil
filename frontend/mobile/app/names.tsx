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
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Address, Block, Button, Field, Figure, Hairline, Head, Line, Note, Pill, Screen, TextLink, useMeasures, Words } from '../components/kit';
import { RealMoneyOnly, State, StepFigure } from '../components/naira/parts';
import { errorMessage } from '../lib/errorMessage';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import { type OwnAddresses, getOwnAddresses } from '../lib/ownAddresses';
import {
  type OwnedName,
  formatNameDate,
  loadOwnedNames,
  rememberOwnName,
} from '../lib/ownedNames';
import { namesContractId } from '../lib/veilIans';
import { orderNoted, settleOrder } from '../services/orderPay';
import { takeName } from '../services/takeName';
import {
  MAX_NAME_LENGTH,
  MAX_TERM_YEARS,
  MIN_NAME_LENGTH,
  MIN_TERM_YEARS,
  SUFFIX,
  VALIDATION_MESSAGES,
  type NameState,
  formatUsdc,
  nameErrorMessage,
  nameState,
  normalizeName,
  pricePerYear,
  quoteFromChain,
  usdcBalance,
  validateName,
} from '../lib/names';

export default function NamesScreen() {
  const router = useRouter();
  const { small } = useMeasures();

  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  // The spending account (`G…`). A name bought on the web for a phone-made
  // wallet is held there, and it is still this user's name.
  const [spendingAddress, setSpendingAddress] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [years, setYears] = useState(MIN_TERM_YEARS);
  const [state, setState] = useState<NameState | null>(null);
  const [checking, setChecking] = useState(false);
  const [quote, setQuote] = useState<bigint | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [boughtHash, setBoughtHash] = useState<string | null>(null);
  /** The name that is theirs now. */
  const [taken, setTaken] = useState('');
  /** The name that was sent for and not confirmed: no other is offered until it is known. */
  const [doubt, setDoubt] = useState<string | null>(null);

  // Names already held by either account, each proved against the registry.
  const [owned, setOwned] = useState<OwnedName[]>([]);
  // True when that could not be fully read: an empty list then means "could
  // not check", not "you hold no name".
  const [ownedUnchecked, setOwnedUnchecked] = useState(false);
  const ownedRef = useRef<OwnedName[]>([]);

  const seq = useRef(0);
  const registryId = useMemo(() => namesContractId(), []);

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
        setTaken(found.orderId);
        setBoughtHash(found.hash);
        return setDoubt(null);
      }
      if (found?.is === 'not-yet') setDoubt(found.orderId);
      if (!doubt) return;
      if (found?.is === 'did-not') setError('It did not go through, and nothing left your wallet. You can take it again.');
      if (found?.is === 'did-not' || found?.is === 'nothing') return setDoubt(null);
      timer = setTimeout(() => void ask(), 4_000);
    };
    void ask();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [doubt, registryId]);

  const refreshBalance = useCallback(async () => {
    if (!walletAddress) return;
    setBalance(await usdcBalance(walletAddress));
  }, [walletAddress]);

  useEffect(() => {
    void refreshBalance();
  }, [refreshBalance]);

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
    setBoughtHash(null);
    setError(null);

    const mine = ++seq.current;
    const timer = setTimeout(() => {
      void Promise.all([
        // Both accounts: a name bought on the web is on the spending account.
        nameState(name, [walletAddress ?? '', spendingAddress ?? '']),
        quoteFromChain(name, years),
      ]).then(([s, q]) => {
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
  }, [name, years, shapeOk, registryId, walletAddress, spendingAddress, refreshOwned]);

  const chargeText = quote !== null ? formatUsdc(quote) : null;
  const short = balance !== null && quote !== null && balance < quote;

  const canBuy =
    Boolean(walletAddress) &&
    Boolean(registryId) &&
    shapeOk &&
    state === 'available' &&
    !short &&
    !busy &&
    !boughtHash;

  const handleBuy = async () => {
    if (!walletAddress || !shapeOk) return;
    setBusy(true);
    setError(null);
    try {
      const took = await takeName(walletAddress, name, years);
      if (took.is === 'not-yet') return setDoubt(name);
      setTaken(name);
      setBoughtHash(took.hash);
      setState('yours');
      await rememberOwnName(name);
      void refreshOwned({ wallet: walletAddress, spending: spendingAddress });
      await refreshBalance();
    } catch (err: unknown) {
      if (isPasskeyCancellation(err)) {
        setError(null);
      } else {
        setError(nameErrorMessage(err, registryId) ?? errorMessage(err));
      }
      if (shapeOk) setState(await nameState(name, [walletAddress, spendingAddress ?? '']));
    } finally {
      setBusy(false);
    }
  };

  // The name just bought has its own card below; do not show it twice.
  const held = boughtHash ? owned.filter((o) => o.name !== name) : owned;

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

  if (boughtHash) {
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
          <StepFigure>{taken.toUpperCase()}</StepFigure>
          <Words style={styles.above}>{`Whoever pays you from Veil or Lobstr can type ${taken}${SUFFIX} instead of 56 letters.`}</Words>
          {taken === name ? (
            <View style={styles.above}>
              {chargeText ? <Line name="You paid" value={`${chargeText} USDC`} /> : null}
              <Line name="For" value={years === 1 ? '1 year' : `${years} years`} />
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
              : 'Veil could not ask whether it is free. That does not mean that it is.';
  const why = !walletAddress ? 'There is no wallet on this phone to take a name for.' : short ? `This costs more USDC than the ${(Number(balance ?? 0n) / 1e7).toFixed(2)} in your wallet.` : null;
  const label = busy
    ? 'Waiting for your passkey'
    : name.length < MIN_NAME_LENGTH
      ? 'Type a name'
      : canBuy && chargeText
        ? `Take it for ${chargeText} USDC`
        : state === 'available' && !checking
          ? short
            ? 'Not enough USDC'
            : 'Asking for the price'
          : checking
            ? 'Looking it up'
            : 'It cannot be taken';

  return (
    <Screen
      key="form"
      testID="names-screen"
      keyboard
      head={<Head title="Veil name" />}
      footOn="sand"
      foot={
        <View style={styles.foot}>
          {error ? <Note tone="bad" testID="names-error">{error}</Note> : null}
          {why && shapeOk && state === 'available' ? <Words as="detail" muted align="center" live testID="names-why">{why}</Words> : null}
          <Button label={label} busy={busy} disabled={!busy && (!canBuy || !chargeText)} onPress={() => void handleBuy()} testID="names-take" />
        </View>
      }
    >
      <Block on="sand">
        {held.map((o) => (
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
          <Words as="heading" style={styles.grow}>{held.length ? 'Another name' : 'Which name?'}</Words>
        </View>
        {held.length ? null : <Words>People type it to pay you, instead of the 56 letters of your address.</Words>}
        <Field
          label="The name you want"
          placeholder="ada"
          value={query}
          onChange={setQuery}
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
          onChange={(next) => setYears(Number(next))}
          names={Object.fromEntries(TERMS.map((n) => [n, n === '1' ? '1 year' : `${n} years`]))}
          label="For how long"
          testID="names-years"
        />
        {/* A name that cannot be had has no price. */}
        {state === 'available' && !checking && chargeText ? (
          <View style={styles.above}>
            <StepFigure unit="USDC" testID="names-price">{chargeText}</StepFigure>
            {years > 1 ? <Line name="A year" value={`${pricePerYear(name.length)} USDC`} /> : null}
            <Line name="Network fee" value="A little XLM" />
            {balance !== null ? <Line name="In your wallet" value={`${(Number(balance) / 1e7).toFixed(2)} USDC`} testID="names-has" /> : null}
          </View>
        ) : null}
        {state === 'available' && !checking && quote === null ? <Words as="detail" muted live>Veil could not read the price just now, so it cannot be taken yet.</Words> : null}
        <Words as="detail" muted style={styles.above}>A name is rented. You can renew it any time before its end. Some time after its end somebody else can take it.</Words>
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
