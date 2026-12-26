/**
 * XLM, paid in naira by bank transfer.
 *
 * Nothing here signs anything. The person gets a Nigerian account number, sends naira
 * from their own bank app, and XLM is sent to the spending account (`G…`): a classic
 * payment cannot name the wallet's contract.
 *
 * An order holds its rate for a while and then its account takes no more payments. So the
 * time that is left stands beside the account number, and afterwards the page says not
 * to send. Whether the XLM is there is read from the ledger, not from the order.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Block, Button, Figure, Head, Hairline, Icon, Keypad, Line, Note, Pill, Press, Screen, useMeasures, Words } from '../components/kit';
import { when } from '../components/money/words';
import { NotConnected } from '../components/naira/NotConnected';
import { clock, coinsIn, copy, KeyedNaira, naira, Quick, Rate, RealMoneyOnly, Reference, State, StepFigure } from '../components/naira/parts';
import { Support } from '../components/naira/Support';
import { useBack } from '../components/naira/useBack';
import { useNetwork } from '../hooks/useNetwork';
import { errorMessage } from '../lib/errorMessage';
import {
  getNairaOrder,
  isNairaOrderTerminal,
  saveNairaOrder,
  updateNairaOrder,
} from '../lib/nairaOrders';
import { getFeePayerAddress } from '../lib/activity';
import {
  createOnrampOrder,
  getCustomerRef,
  getOnrampRate,
  isNairaKycMismatch,
  isNairaVerified,
  getOnrampStatus,
  notChecked,
  forgetOnrampOrder,
  loadOnrampOrder,
  rememberOnrampOrder,
  secondsUntil,
  setNairaKycMismatch,
  type NairaCoin,
  type OnrampOrder,
} from '../lib/onramp';
import {
  lateCheckSecondsRemaining,
  resolveFinalStatusCheck,
  resolveRestoredOnrampStep,
  shouldPollOnramp,
  transitionOnStatus,
  transitionOnTick,
  type OnrampStep,
} from '../lib/onrampOrderState';
import { cashOutStand } from '../lib/cashOutOrderState';
import { purchaseStand, type PurchaseStand } from '../lib/orderStand';
import { arrivedForOrder } from '../services/arrived';

/**
 * Coins a user may buy with naira. XLM only, for now.
 *
 * Linq told us on 2026-10-19 that they hold liquidity to provision XLM and not
 * USDC. This is the one direction where that matters: the user transfers naira
 * from their own bank app and *Linq* delivers the crypto, so offering a coin
 * they cannot source takes real money for an order that cannot be filled.
 * wraith refuses such an order outright, so leaving the option on screen would
 * only move the failure to after the user had paid.
 *
 * Selling and paying bills still take both — the offramp sends crypto *to*
 * Linq, and a bill is funded from the user's own balance.
 *
 * Add `'usdc'` back here when Linq can source it; nothing else needs to change.
 */
const BUYABLE_COINS: readonly NairaCoin[] = ['xlm'];

type Step = OnrampStep;

/** How a transfer that is waited for is told. A word that nobody knows is not called progress. */
function tell(status: string, code: string): { stand: PurchaseStand; heading: string; words: string } {
  const stand = purchaseStand(status);
  if (stand === 'returning') return { stand, heading: 'On its way back', words: 'Your naira are being sent back. Look at the messages of your bank.' };
  if (stand === 'cancelling') return { stand, heading: 'Being cancelled', words: 'The order is being cancelled. Do not send anything to its account any more.' };
  if (/processing/i.test(status)) return { stand: 'moving', heading: 'On its way', words: `The order is under way. Your ${code} comes into your balance by itself.` };
  return { stand: 'waiting', heading: 'Waiting for your transfer', words: `Veil asks until it is there. Your ${code} comes into your balance by itself.` };
}

/** The server saw the transfer, or does something with the order: nobody has to look for it any more. */
const wasSeen = (status: string): boolean => tell(status, '').stand !== 'waiting';

const QUICK_AMOUNTS = [5000, 10000, 20000];

export default function BuyWithNairaScreen() {
  const router = useRouter();
  const { small, width } = useMeasures();

  // Linq has no sandbox. A G-address is valid on both networks, so a testnet
  // order would take real naira and deliver to an address this build never
  // shows. wraith refuses it; saying so here saves the round trip.
  const { networkName } = useNetwork();
  const mainnetOnly = networkName !== 'mainnet';

  const [step, setStep] = useState<Step>('amount');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [customerRef, setCustomerRef] = useState<string | null>(null);

  const [coin, setCoin] = useState<NairaCoin>(BUYABLE_COINS[0]);
  const [amountNGN, setAmountNGN] = useState('');

  // 'loading' and 'failed' are distinct: a missing rate is not the same as a
  // rate we have not asked for yet, and the CTA must not be live for either.
  const [rate, setRate] = useState<number | null>(null);
  const [rateState, setRateState] = useState<'loading' | 'ready' | 'failed'>('loading');

  const [deliveryAddress, setDeliveryAddress] = useState<string | null>(null);
  const [order, setOrder] = useState<OnrampOrder | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [lateSecondsLeft, setLateSecondsLeft] = useState<number | null>(null);
  const [status, setStatus] = useState<string>('initiated');
  /** What the ledger says came in, once the order is done. */
  const [came, setCame] = useState<{ amount: number; at: number } | null>(null);
  const [checkingFinal, setCheckingFinal] = useState(false);

  // Set when Linq says this reference has not completed KYC, after the
  // verification screen believed it had. Terminal on purpose — there is no
  // in-app route out of it, and pretending otherwise is what loops.
  const [kycMismatch, setKycMismatch] = useState(false);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const finalCheckStartedForOrderRef = useRef<string | null>(null);

  /** The check of the NIN is a page of its own, which Airtime sends people to as well. It comes back here by itself. */
  const goVerify = useCallback(() => {
    router.replace({
      pathname: '/verify',
      params: {
        returnTo: '/buy-ngn',
        label: 'Buy with naira',
        summary: `${coin.toUpperCase()} with naira`,
      },
    });
  }, [router, coin]);

  // ── Who we are, to Linq ────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      // One shared question, the same one Airtime asks. This screen used to
      // read the `veil_ngn_customer` blob directly and look for `verified` on
      // it — but `/verify` records the result under its own key, so a person
      // who had just verified arrived here, failed a check against a blob
      // nothing writes any more, and was sent straight back to the start of
      // verification. That is a loop with no exit.
      //
      // `getCustomerRef` and `isNairaVerified` both still read the legacy blob,
      // so nobody who verified before this change is asked twice — which
      // matters, because Linq allows one verified customer per NIN forever.
      const [ref, verified, mismatch] = await Promise.all([
        getCustomerRef().catch(() => null),
        isNairaVerified().catch(() => false),
        isNairaKycMismatch().catch(() => false),
      ]);
      if (cancelled) return;
      setCustomerRef(ref);
      // A known mismatch outlives the screen it was found on. Sending someone
      // in that state to verify again is the loop described in lib/onramp.ts.
      if (mismatch) {
        setKycMismatch(true);
        return;
      }
      if (!verified) goVerify();
    })();
    return () => {
      cancelled = true;
    };
  }, [goVerify]);

  // ── Where Linq delivers ───────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const addr = await getFeePayerAddress().catch(() => null);
      if (!cancelled) setDeliveryAddress(addr);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // ── Rate ──────────────────────────────────────────────────────────────────
  const loadRate = useCallback(async () => {
    if (mainnetOnly) return;
    setRateState('loading');
    try {
      // Per coin: the two are different prices, so switching the toggle has to
      // re-fetch rather than reuse whatever the other one quoted.
      setRate(await getOnrampRate(coin));
      setRateState('ready');
    } catch {
      setRate(null);
      setRateState('failed');
    }
  }, [mainnetOnly, coin]);

  useEffect(() => {
    void loadRate();
  }, [loadRate]);

  // ── Restore a live order ──────────────────────────────────────────────────
  // Paying means leaving for a banking app, and Android may kill this process
  // while that happens. Coming back to the amount field, with the account
  // number gone, is how someone pays an order they can no longer track — or
  // creates a second one and leaves two live accounts against one payment.
  useEffect(() => {
    let cancelled = false;
    void loadOnrampOrder().then((pending) => {
      if (cancelled || !pending) return;
      const restoredStep = resolveRestoredOnrampStep(
        pending.expiresAt,
        Boolean(pending.paidClaimed),
        Date.now(),
        pending.terminalStep,
      );
      if (!restoredStep) {
        void forgetOnrampOrder();
        return;
      }
      setOrder(pending);
      setStatus(pending.status);
      if (restoredStep === 'unconfirmed' && !pending.terminalStep) {
        // The extra checking window ended while the app was closed. Ask the
        // server one last time before giving up on the transfer.
        setLateSecondsLeft(0);
        setCheckingFinal(true);
        setStep('waiting_late');
      } else {
        setStep(restoredStep);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const seen = wasSeen(status);
  // ── Countdown ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!order || !shouldPollOnramp(step)) return;
    const tick = () => {
      const now = Date.now();
      setSecondsLeft(secondsUntil(order.expiresAt));
      setLateSecondsLeft(lateCheckSecondsRemaining(order.expiresAt, now));
      // The time was for the transfer, and the transfer is there.
      if (seen && step !== 'pay') return;
      const next = transitionOnTick(step, order.expiresAt, now);
      if (next.step === 'unconfirmed') {
        // Ask the server one last time before moving to `unconfirmed`, in case
        // the transfer settled while the app was in the background.
        if (step !== 'waiting_late') {
          setStep('waiting_late');
        }
        setCheckingFinal(true);
        return;
      }
      if (next.step === 'expired') {
        void (async () => {
          const stored = await getNairaOrder('buy', order.orderId);
          if (stored && !isNairaOrderTerminal(stored)) {
            await updateNairaOrder('buy', order.orderId, { status: 'expired' });
          }
        })();
      }
      if (next.step !== step) {
        setStep(next.step);
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [order, step, seen]);

  // ── Final status check before giving up ───────────────────────────────────
  useEffect(() => {
    const ref = customerRef ?? order?.customerRef;
    if (!checkingFinal || !order || !ref) return;
    if (finalCheckStartedForOrderRef.current === order.orderId) return;
    finalCheckStartedForOrderRef.current = order.orderId;

    let cancelled = false;
    let finished = false;
    void (async () => {
      let latestStatus: string | null = null;
      try {
        const s = await getOnrampStatus(ref, order.orderId);
        if (cancelled) return;
        latestStatus = s.status || null;
        if (s.status) setStatus(s.status);
        void updateNairaOrder('buy', order.orderId, { status: s.status });
      } catch {
        if (cancelled) return;
      }
      finished = true;
      if (latestStatus !== null && wasSeen(latestStatus)) {
        setCheckingFinal(false);
        return setStep('waiting');
      }
      const next = resolveFinalStatusCheck(latestStatus);
      if (next.forgetOrder) {
        void forgetOnrampOrder();
      } else if (next.step === 'failed' || (next.step === 'unconfirmed' && latestStatus !== null)) {
        // A status that could not be read is not saved as the final answer, so
        // the next opening of the screen asks again.
        const updated: OnrampOrder = {
          ...order,
          status: latestStatus ?? order.status,
          terminalStep: next.step,
        };
        setOrder(updated);
        void rememberOnrampOrder(updated);
      }
      setCheckingFinal(false);
      if (next.step === 'failed') {
        setError(null);
      }
      setStep(next.step);
    })();

    return () => {
      cancelled = true;
      // Cut off before it had an answer (the customer reference arrived, say):
      // let the next run of this effect start the check again.
      if (!finished) finalCheckStartedForOrderRef.current = null;
    };
  }, [checkingFinal, order, customerRef]);

  // ── Status polling, only while an order is live ───────────────────────────
  useEffect(() => {
    // One that failed after the transfer was sent is asked about too: the naira have to come back.
    const failedPaid = step === 'failed' && Boolean(order?.paidClaimed) && purchaseStand(status) !== 'returned';
    // So is one whose time is over: the transfer may have been sent without a word here.
    if (!order || !customerRef || !(shouldPollOnramp(step) || step === 'expired' || failedPaid) || checkingFinal) return;
    let cancelled = false;
    const check = async () => {
      try {
        const s = await getOnrampStatus(customerRef, order.orderId);
        if (cancelled || !s.status) return;
        setStatus(s.status);
        const stand = purchaseStand(s.status);
        // The phone knows that the time is over. That the server still waits is no news.
        if (step !== 'expired' || stand !== 'waiting') void updateNairaOrder('buy', order.orderId, { status: s.status });
        if (failedPaid) {
          if (stand === 'done') {
            void forgetOnrampOrder();
            setStep('done');
          }
          return;
        }
        // The transfer was seen before anybody said that it was sent.
        if ((step === 'pay' || step === 'expired') && wasSeen(s.status)) {
          const seen: OnrampOrder = { ...order, status: s.status, paidClaimed: true };
          setOrder(seen);
          void rememberOnrampOrder(seen);
          return setStep('waiting');
        }
        if (step === 'pay' && cashOutStand(s.status) === 'expired') return setStep('expired');
        if (step === 'expired') {
          if (stand === 'done') {
            void forgetOnrampOrder();
            setStep('done');
          } else if (stand === 'returned') {
            const back: OnrampOrder = { ...order, status: s.status, paidClaimed: true, terminalStep: 'failed' };
            setOrder(back);
            void rememberOnrampOrder(back);
            setStep('failed');
          }
          return;
        }
        const next = transitionOnStatus(step, s.status);
        if (next.forgetOrder) {
          void forgetOnrampOrder();
        } else if (next.step === 'failed') {
          const updated: OnrampOrder = { ...order, status: s.status, terminalStep: 'failed' };
          setOrder(updated);
          void rememberOnrampOrder(updated);
        }
        if (next.step !== step) {
          if (next.step === 'failed') {
            setError(null);
          }
          setStep(next.step);
        }
      } catch {
        // Silent: a failed poll is not news the user can act on, and the
        // countdown already tells them where they stand.
      }
    };
    void check();
    pollRef.current = setInterval(check, 12_000);
    return () => {
      cancelled = true;
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [order, customerRef, step, checkingFinal, status]);

  // ── The XLM itself ────────────────────────────────────────────────────────
  useEffect(() => {
    if (step !== 'done' || !order || came) return;
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      const to = deliveryAddress ?? (await getFeePayerAddress().catch(() => null));
      // Without `madeAt`, the ledger is looked through from two hours before the order's end.
      const since = order.madeAt ?? new Date(order.expiresAt).getTime() - 7_200_000;
      const found = to ? await arrivedForOrder(order.orderId, to, coin, order.amountStableCoin, since).catch(() => null) : null;
      if (!here) return;
      if (found) return setCame(found);
      timer = setTimeout(() => void look(), 5_000);
    };
    void look();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [step, order, came, coin, deliveryAddress]);

  /** Asks once more about an order that Veil had stopped asking about. */
  const lookAgain = useCallback(() => {
    if (!order) return;
    finalCheckStartedForOrderRef.current = null;
    setCheckingFinal(true);
    setStep('waiting_late');
  }, [order]);

  const resetOrder = useCallback(() => {
    void forgetOnrampOrder();
    finalCheckStartedForOrderRef.current = null;
    setCheckingFinal(false);
    setOrder(null);
    setSecondsLeft(null);
    setLateSecondsLeft(null);
    setCame(null);
    setStatus('initiated');
    setError(null);
    setStep('amount');
    void loadRate();
  }, [loadRate]);

  const ngn = Number(amountNGN.replace(/[^\d.]/g, '')) || 0;
  const code = coin.toUpperCase();
  const youGet = rate && ngn > 0 ? ngn / rate : 0;

  // ── Create the order ──────────────────────────────────────────────────────
  const getPaymentDetails = useCallback(async () => {
    if (!customerRef || !deliveryAddress) return;
    setBusy(true);
    setError(null);
    try {
      // Re-read the rate immediately before locking it. The one on screen may
      // be a minute old and XLM floats; this is the number the order carries.
      const fresh = await getOnrampRate(coin);
      setRate(fresh);
      const created = await createOnrampOrder({
        customerRef,
        amountStableCoin: Number((ngn / fresh).toFixed(7)),
        walletAddress: deliveryAddress,
        rate: fresh,
        coin,
      });
      const kept: OnrampOrder = { ...created, rate: fresh, madeAt: Date.now() };
      void rememberOnrampOrder(kept);
      void saveNairaOrder({
        kind: 'buy',
        orderId: created.orderId,
        amountNGN: created.amountNgn,
        amountCrypto: created.amountStableCoin,
        asset: coin,
        status: created.status,
        customerRef: created.customerRef,
        until: new Date(created.expiresAt).getTime(),
      });
      setOrder(kept);
      setStatus(created.status);
      setStep('pay');
    } catch (err) {
      const message = errorMessage(err);

      // The answer that decides whether this wallet has a NIN that was checked. Typing it
      // again changes nothing, so the page says what does.
      if (notChecked(message)) {
        await setNairaKycMismatch(true);
        setKycMismatch(true);
        return;
      }

      setError(message);
    } finally {
      setBusy(false);
    }
  }, [customerRef, deliveryAddress, ngn, coin]);

  const leave = useCallback(() => (router.canGoBack?.() ? router.back() : router.replace('/')), [router]);
  const toAmount = useCallback(() => setStep('amount'), []);
  useBack(step === 'confirm' && !busy ? toAmount : null);
  const get = (amount: number) => `${coinsIn(amount)} ${code}`;
  const bank = order ? `${order.bankName} ··${order.accountNumber.slice(-4)}` : '';
  const claim = (paidClaimed: boolean) => {
    if (!order) return;
    const updated: OnrampOrder = { ...order, paidClaimed };
    setOrder(updated);
    void rememberOnrampOrder(updated);
    setStep(paidClaimed ? 'waiting' : 'pay');
  };

  if (mainnetOnly) {
    return (
      <RealMoneyOnly title="Buy with naira" shout="Naira buys real money" testID="buy-real-money">
        There is no test naira. On the main network you send naira from any Nigerian bank app, and XLM comes into this wallet.
      </RealMoneyOnly>
    );
  }

  if (kycMismatch) return <NotConnected title="Buy with naira" customerRef={customerRef} returnTo="/buy-ngn" testID="buy-stranded" />;

  if (step === 'pay' && order) {
    return (
      <Screen
        key="pay"
        testID="buy-pay"
        head={<Head title="Buy with naira" onBack={leave} />}
        footOn="sand"
        foot={<Button label="I have sent the transfer" onPress={() => claim(true)} testID="buy-paid" />}
      >
        <Block on="sand">
          <View style={styles.top}>
            <Words as="heading" style={styles.grow}>Send exactly this</Words>
            {secondsLeft === null ? null : <Words as="label" num label={`${clock(secondsLeft)} left`} testID="buy-left">{`${clock(secondsLeft)} left`}</Words>}
          </View>
          <Press label={`Copy ${naira(order.amountNgn)}`} onPress={() => copy(String(order.amountNgn), 'The amount is copied.')} style={styles.copied} testID="buy-copy-amount">
            <Figure size={small ? 72 : 104} room={width - 88} silent>{naira(order.amountNgn)}</Figure>
            <Icon name="copy" />
          </Press>
          <Hairline />
          <Words as="detail" muted style={styles.above}>To this account</Words>
          <Press label={`Copy the account number ${order.accountNumber.split('').join(' ')}`} onPress={() => copy(order.accountNumber, 'The account number is copied.')} style={styles.copied} testID="buy-copy-account">
            <Figure size={small ? 48 : 60} room={width - 88} silent>{order.accountNumber}</Figure>
            <Icon name="copy" />
          </Press>
          <Line name="Bank" value={order.bankName} />
          <Line name="Account name" value={order.accountName} />
          <Line name="You get, about" value={get(order.amountStableCoin)} testID="buy-order-gets" />
          {ngn > 0 && Math.abs(order.amountNgn - ngn) >= 1 ? <Note style={styles.above} testID="buy-other-sum">{`The order came out at ${naira(order.amountNgn)}, not the ${naira(ngn)} you typed.`}</Note> : null}
          <Note style={styles.above}>
            {`Your bank will show the name ${order.accountName}. That is right: this account takes the transfer for your order.`}
          </Note>
          <Words as="detail" muted style={styles.above}>
            You can leave Veil to make the transfer. The order stays open until it is paid or its time is over. After that, do not send to this account.
          </Words>
        </Block>
      </Screen>
    );
  }

  if ((step === 'waiting' || (step === 'waiting_late' && seen)) && order) {
    const told = tell(status, code);
    return (
      <Screen
        key={`waiting-${told.heading}`}
        head={<Head title="Buy with naira" onBack={leave} />}
        footOn="sand"
        foot={
          <View style={styles.foot}>
            <Button label="Back to Home" onPress={leave} testID="buy-home" />
            {told.stand === 'waiting' ? <Button outline label="I have not sent it yet" onPress={() => claim(false)} testID="buy-not-paid" /> : null}
          </View>
        }
      >
        <Block on="sand" testID="buy-waiting">
          <View style={styles.top}>
            <Words as="heading" live style={styles.grow} testID="buy-heading">{told.heading}</Words>
          </View>
          <StepFigure>{naira(order.amountNgn)}</StepFigure>
          <View style={styles.above}>
            {told.stand !== 'waiting' || secondsLeft === null ? null : <Line name="The order is open for" value={clock(secondsLeft)} />}
            <Line name="You get, about" value={get(order.amountStableCoin)} />
            <Line name="To" value={bank} />
            <Reference of={order.orderId} testID="buy-reference" />
          </View>
          <Words live style={styles.above} testID="buy-status">{told.words}</Words>
          <Words as="detail" muted style={styles.above}>You can close the app. Do not send it a second time.</Words>
        </Block>
      </Screen>
    );
  }

  if (step === 'waiting_late' && order) {
    return (
      <State
        title="Buy with naira"
        onBack={leave}
        testID="buy-late"
        shout="Not seen yet"
        words={`The time of the order is over, but a bank transfer can take longer. Veil still looks for your ${naira(order.amountNgn)}.`}
        foot={<Button label="Back to Home" onPress={leave} testID="buy-home" />}
      >
        <View>
          <Line name="Looking for" value={naira(order.amountNgn)} />
          <Line name="To" value={bank} />
          {checkingFinal ? <Line name="Now" value="Looking one last time" /> : lateSecondsLeft === null ? null : <Line name="For another" value={clock(lateSecondsLeft)} />}
        </View>
        <Words as="detail" muted>{`Do not send it again. Your ${code} comes into your balance when it arrives.`}</Words>
      </State>
    );
  }

  if (step === 'unconfirmed' && order) {
    return (
      <State
        title="Buy with naira"
        onBack={leave}
        testID="buy-unconfirmed"
        shout="Not confirmed yet"
        words={`Veil has not seen your ${naira(order.amountNgn)} yet. That does not mean that your transfer failed.`}
        foot={
          <>
            <Button label="Look again" onPress={lookAgain} testID="buy-look-again" />
            <Button outline label="Start a new order" onPress={resetOrder} testID="buy-new" />
          </>
        }
      >
        <View>
          <Line name="To" value={bank} />
          <Reference of={order.orderId} testID="buy-reference" />
        </View>
        <Support reference={order.orderId} before={`Do not send it again. Look in your bank app whether it went out or came back. Did it go out, and no ${code} comes?`} />
      </State>
    );
  }

  if (step === 'done' && order) {
    // "Sent" is the word of the order. "Arrived" is the word of the ledger.
    return (
      <Screen
        key={came ? 'arrived' : 'sent'}
        head={<Head title="Buy with naira" onBack={leave} />}
        footOn={came ? 'teal' : 'sand'}
        foot={<Button label={came ? 'Done' : 'Back to Home'} onPress={leave} testID="buy-home" />}
      >
        <Block on={came ? 'teal' : 'sand'} testID={came ? 'buy-done' : 'buy-sent'}>
          <View style={styles.top}>
            <Words as="heading" live style={[styles.ended, styles.grow]}>{came ? 'It has arrived' : 'Sent to you'}</Words>
          </View>
          <StepFigure unit={code}>{coinsIn(came ? came.amount : order.amountStableCoin)}</StepFigure>
          <Words style={styles.above}>
            {came ? `Your ${code} is in your spending account.` : `The order says that your ${code} is sent. Veil is looking for it in your spending account.`}
          </Words>
          <View style={styles.above}>
            <Line name="You paid" value={naira(order.amountNgn)} />
            {order.rate ? <Line name="Rate" value={`${naira(order.rate)} for 1 ${code}`} /> : null}
            {came ? <Line name="When" value={when(came.at)} testID="buy-when" /> : null}
            <Reference of={order.orderId} testID="buy-reference" />
          </View>
          {came ? null : <Words as="detail" muted style={styles.above}>You can close the app. Your balance shows it when it is there.</Words>}
        </Block>
      </Screen>
    );
  }

  if (step === 'expired' && order) {
    return (
      <State
        title="Buy with naira"
        onBack={leave}
        testID="buy-expired"
        shout="The time is over"
        words="Veil has seen no transfer for this order."
        foot={
          <>
            <Button label="Start a new order" onPress={resetOrder} testID="buy-new" />
            <Button outline label="I have sent it already" onPress={() => claim(true)} testID="buy-sent-already" />
          </>
        }
      >
        {/* The account is still among the last ones in their bank app. */}
        <Note tone="bad" testID="buy-do-not-send">{`Do not send money to ${order.accountNumber}, ${order.bankName}, any more.`}</Note>
        <Words as="detail" muted>If you sent it already, do not start a new order: say so, and Veil goes on looking.</Words>
      </State>
    );
  }

  if (step === 'failed') {
    const back = purchaseStand(status) === 'returned';
    const returning = purchaseStand(status) === 'returning';
    const claimed = Boolean(order?.paidClaimed);
    return (
      <State
        key={back ? 'returned' : returning ? 'returning' : 'failed'}
        title="Buy with naira"
        onBack={leave}
        testID={back ? 'buy-returned' : 'buy-failed'}
        shout={back ? 'Your naira went back' : returning ? 'On its way back' : 'The order failed'}
        words={
          back
            ? 'They were sent back to the bank they came from. Look at the messages of your bank.'
            : returning
              ? 'Your naira are being sent back.'
              : claimed
              ? 'If you sent the transfer, Veil does not know yet what became of it, and keeps asking.'
              : 'Its account is not used any more. Do not send anything to it.'
        }
        foot={
          <>
            <Button label={claimed && !back ? 'Back to Home' : 'Start a new order'} onPress={claimed && !back ? leave : resetOrder} testID={claimed && !back ? 'buy-home' : 'buy-new'} />
            <Button outline label={claimed && !back ? 'Start a new order' : 'Back to Home'} onPress={claimed && !back ? resetOrder : leave} testID={claimed && !back ? 'buy-new' : 'buy-home'} />
          </>
        }
      >
        {order && (claimed || back) ? (
          <View>
            <Line name="Amount" value={naira(order.amountNgn)} />
            <Line name="To" value={bank} />
            <Reference of={order.orderId} testID="buy-reference" />
          </View>
        ) : null}
        {order && claimed && !back ? <Support reference={order.orderId} before="Look at the messages of your bank. Do the naira not come back?" /> : null}
      </State>
    );
  }

  if (step === 'confirm') {
    return (
      <Screen
        key="confirm"
        testID="buy-confirm"
        head={<Head title="Buy with naira" onBack={toAmount} />}
        footOn="sand"
        foot={
          <View style={styles.foot}>
            {error ? <Note tone="bad" testID="buy-error">{error}</Note> : null}
            {deliveryAddress ? null : <Words as="detail" muted align="center">Veil does not know yet where the XLM should go.</Words>}
            <Button label={busy ? 'Opening the order' : 'Show me where to pay'} busy={busy} disabled={!busy && !deliveryAddress} onPress={() => void getPaymentDetails()} testID="buy-get-details" />
          </View>
        }
      >
        <Block on="sand">
          <View style={styles.top}>
            <Words as="heading" style={styles.grow}>You get, about</Words>
          </View>
          <StepFigure unit={code} testID="buy-gets">{coinsIn(youGet)}</StepFigure>
          <View style={styles.above}>
            <Line name="You send" value={naira(ngn)} />
            {rate ? <Line name="Rate" value={`${naira(rate)} for 1 ${code}`} /> : null}
            <Line name="Into" value="Your spending account" />
          </View>
          <Words as="detail" muted style={styles.above}>
            Nothing is paid yet. The order fixes the rate, and then you see the bank account to send the naira to.
          </Words>
        </Block>
      </Screen>
    );
  }

  return (
    <Screen
      key="amount"
      testID="buy-form"
      head={<Head title="Buy with naira" />}
      footOn="sand"
      keys={<Keypad value={amountNGN} onChange={setAmountNGN} decimals={0} />}
      foot={
        <View style={styles.foot}>
          {error ? <Note tone="bad" testID="buy-error">{error}</Note> : null}
          <Button label={ngn > 0 ? 'Go on' : 'Type an amount'} disabled={rateState !== 'ready' || ngn <= 0} onPress={() => setStep('confirm')} testID="buy-continue" />
        </View>
      }
    >
      <Block on="sand">
        <View style={styles.top}>
          <Words as="heading" style={styles.grow}>You send</Words>
          {/* One coin needs no choice. */}
          {BUYABLE_COINS.length > 1 ? (
            <Pill options={BUYABLE_COINS.map((c) => c.toUpperCase())} value={code} onChange={(next) => setCoin(next.toLowerCase() as NairaCoin)} label="What you get" />
          ) : null}
        </View>
        <KeyedNaira value={amountNGN} testID="buy-typed" />
        <Quick amounts={QUICK_AMOUNTS} onPick={(q) => setAmountNGN(String(q))} />
        <View style={styles.above}>
          {rateState === 'ready' && youGet > 0 ? <Line name="You get, about" value={get(youGet)} testID="buy-you-get" /> : null}
          <Rate state={rateState} words={rate ? `${naira(rate)} for 1 ${code}` : ''} again={() => void loadRate()} />
        </View>
        <Words as="detail" muted style={styles.above}>You pay by bank transfer, from any Nigerian bank app. The rate is fixed when the order is made, not before.</Words>
      </Block>
    </Screen>
  );
}

const styles = StyleSheet.create({
  foot: { gap: 12 },
  above: { marginTop: 8 },
  // The same on every step, so that the figure under it does not move.
  top: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
  ended: { fontSize: 28, lineHeight: 34 },
  grow: { flex: 1 },
  copied: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 56 },
});
