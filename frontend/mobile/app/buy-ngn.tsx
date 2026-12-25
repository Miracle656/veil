/**
 * Buy XLM with naira.
 *
 * Screens a1–a6 of the design, plus the expired case (f1).
 *
 * ## Nothing here signs anything
 *
 * This whole flow is passkey-free. The user is handed a Nigerian account
 * number, transfers naira from their own bank app, and Linq delivers the crypto.
 * The wallet is a destination, not a signer. (Bills are the opposite: their
 * deposit is crypto leaving this wallet, and that payment is signed.)
 *
 * ## Where the money actually lands
 *
 * Linq pays by classic operation, which **cannot name a contract** as a
 * destination — so the delivery address is the fee-payer `G…` account, not the
 * `C…` smart wallet. That is not a compromise: `loadHoldings` already combines
 * the contract's native XLM with the fee-payer account's classic balances, so
 * what arrives there is what the wallet shows. wraith refuses a `C…` before it
 * reaches Linq, and the receive screen made exactly this mistake once.
 *
 * ## The countdown is load-bearing
 *
 * An order holds its rate for a window and then dies, and the account stops
 * accepting the payment. The person this protects is the one who left for their
 * bank app with the number on screen — so the remaining time travels with the
 * account number on every screen that shows it, and the expired screen says
 * plainly not to send.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Block, Button, Figure, Head, Hairline, Line, Note, Pill, Press, Screen, useMeasures, Words, Icon } from '../components/kit';
import { clock, coins, copy, naira, Quick, Rate, RealMoneyOnly, State, TypedNaira } from '../components/naira/parts';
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
  resetNairaVerification,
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

/** Verification is once per person, so the outcome is remembered. */

const QUICK_AMOUNTS = [2000, 5000, 10000, 20000];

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
  const [, setStatus] = useState<string>('initiated');
  const [checkingFinal, setCheckingFinal] = useState(false);

  // Set when Linq says this reference has not completed KYC, after the
  // verification screen believed it had. Terminal on purpose — there is no
  // in-app route out of it, and pretending otherwise is what loops.
  const [kycMismatch, setKycMismatch] = useState(false);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const finalCheckStartedForOrderRef = useRef<string | null>(null);

  /**
   * Hand the one-time check to `/verify`, which both naira flows share.
   *
   * It used to be five stacked inputs on this screen, which meant Airtime
   * either grew its own copy or — as it did — skipped the rule entirely. A NIN
   * also deserves a screen of its own, with room to say what it is for and that
   * we do not keep it; it does not get that sandwiched between a phone number
   * and a Verify button.
   *
   * `replace`, not `push`: there is nothing on this screen worth coming back
   * to before verification, and /verify sends them here itself when it is done.
   */
  const goVerify = useCallback(() => {
    router.replace({
      pathname: '/verify',
      params: {
        returnTo: '/buy-ngn',
        label: 'Buy with naira',
        // The coin they actually picked. This said XLM whatever was selected,
        // so someone buying USDC was told mid-verification that they were
        // buying XLM — at the one moment the app is asking them to trust it
        // with their NIN.
        summary: `Buying ${coin.toUpperCase()} with naira`,
      },
    });
  }, [router, coin]);

  // The way out of the mismatch above, and the only one.
  //
  // Support re-binds the reference on Linq's side; nothing reaches the app when
  // that happens, so this is the person telling us it did. It drops both local
  // verdicts and sends them back through verification, where Linq is the
  // authority again. If support has not actually re-bound it, the NIN comes
  // back spent and they land right back here — no worse off, and no loop,
  // because getting here took a deliberate press.
  const [retrying, setRetrying] = useState(false);
  const retryVerification = useCallback(async () => {
    setRetrying(true);
    try {
      await resetNairaVerification();
      setKycMismatch(false);
      goVerify();
    } finally {
      setRetrying(false);
    }
  }, [goVerify]);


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

  // ── Countdown ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!order || !shouldPollOnramp(step)) return;
    const tick = () => {
      const now = Date.now();
      setSecondsLeft(secondsUntil(order.expiresAt));
      setLateSecondsLeft(lateCheckSecondsRemaining(order.expiresAt, now));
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
      if (next.forgetOrder) {
        void forgetOnrampOrder();
        void (async () => {
          const stored = await getNairaOrder('buy', order.orderId);
          if (stored && !isNairaOrderTerminal(stored.status)) {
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
  }, [order, step]);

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
        latestStatus = s.status;
        setStatus(s.status);
        void updateNairaOrder('buy', order.orderId, { status: s.status });
      } catch {
        if (cancelled) return;
      }
      finished = true;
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
    if (!order || !customerRef || !shouldPollOnramp(step) || checkingFinal) return;
    let cancelled = false;
    const check = async () => {
      try {
        const s = await getOnrampStatus(customerRef, order.orderId);
        if (cancelled) return;
        setStatus(s.status);
        void updateNairaOrder('buy', order.orderId, { status: s.status });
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
  }, [order, customerRef, step, checkingFinal]);

  const resetOrder = useCallback(() => {
    void forgetOnrampOrder();
    finalCheckStartedForOrderRef.current = null;
    setCheckingFinal(false);
    setOrder(null);
    setSecondsLeft(null);
    setLateSecondsLeft(null);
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
      void rememberOnrampOrder(created);
      void saveNairaOrder({
        kind: 'buy',
        orderId: created.orderId,
        amountNGN: created.amountNgn,
        amountCrypto: created.amountStableCoin,
        asset: coin,
        status: created.status,
        customerRef: created.customerRef,
      });
      setOrder(created);
      setStatus(created.status);
      setStep('pay');
    } catch (err) {
      const message = errorMessage(err);

      // Linq is the authority on whether this reference is verified, and this
      // is where it answers. The verification screen may have waved the user
      // through on an "already used" NIN, assuming the reference it held was
      // the verified one. When that assumption is wrong, it is wrong here.
      //
      // Do NOT send them back to re-enter the NIN: dedup refuses it, the
      // screen waves them through again, and this fails again — a loop that
      // teaches nothing. Say what is actually true instead, and name the
      // reference, because that is the only thing that identifies the account
      // to support.
      if (/not completed kyc|not verified|kyc/i.test(message)) {
        // Its own flag, not `setNairaVerified(false)`. Clearing the verified
        // flag would send them to /verify on the next visit, where the NIN is
        // refused as already used, which marks them verified, which fails here
        // again. The flag below keeps them on the explanation instead.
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

  if (kycMismatch) {
    return (
      <State
        title="Buy with naira"
        testID="buy-stranded"
        shout="Support has to help here"
        words="Your NIN is verified, but for another reference, most likely one from before this wallet. A NIN can verify only one, so nothing you do in the app changes that."
        foot={<Button label={retrying ? 'Starting over' : 'Support has done it'} busy={retrying} onPress={() => void retryVerification()} testID="buy-retry-verify" />}
      >
        {customerRef ? <Line name="Your reference" value={customerRef} mono icon="copy" onPress={() => copy(customerRef, 'The reference is copied.')} testID="buy-reference" /> : null}
        <Words as="detail" muted>Send this reference to support. They connect it to your NIN, and then you can go on here.</Words>
      </State>
    );
  }

  if (step === 'pay' && order) {
    return (
      <Screen
        testID="buy-pay"
        head={<Head title="Buy with naira" onBack={leave} />}
        footOn="sand"
        foot={<Button label="I have sent the transfer" onPress={() => claim(true)} testID="buy-paid" />}
      >
        <Block on="sand">
          <View style={styles.across}>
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
          <Note style={styles.above}>
            {`Your bank will show the name ${order.accountName}. That is right: it takes this transfer in for your order.`}
          </Note>
          <Words as="detail" muted style={styles.above}>
            You can leave Veil to make the transfer. The order stays open until it is paid or its time is over. After that, do not send to this account.
          </Words>
        </Block>
      </Screen>
    );
  }

  if (step === 'waiting' && order) {
    return (
      <State
        title="Buy with naira"
        onBack={leave}
        testID="buy-waiting"
        shout="Waiting for your transfer"
        words={`Veil sees it as soon as it is there, usually a minute or two after you send. You can close the app: your ${code} comes into your balance by itself.`}
        foot={
          <>
            <Button label="Back to Home" onPress={leave} testID="buy-home" />
            <Button outline label="I have not paid yet" onPress={() => claim(false)} testID="buy-not-paid" />
          </>
        }
      >
        <View>
          <Line name="Waiting for" value={naira(order.amountNgn)} />
          <Line name="To" value={bank} />
          {secondsLeft === null ? null : <Line name="The order is open for" value={clock(secondsLeft)} />}
        </View>
      </State>
    );
  }

  if (step === 'waiting_late' && order) {
    return (
      <State
        title="Buy with naira"
        onBack={leave}
        testID="buy-late"
        shout="Not seen yet"
        words={`The time of the order is over, but a bank transfer can take a few minutes more. Veil still looks for your ${naira(order.amountNgn)}.`}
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
        words={`Your ${naira(order.amountNgn)} has not shown up, so Veil stopped looking by itself. This does not mean that your transfer failed.`}
        foot={
          <>
            <Button label="Back to Home" onPress={leave} testID="buy-home" />
            <Button outline label="Start a new order" onPress={resetOrder} testID="buy-new" />
          </>
        }
      >
        <View>
          <Line name="To" value={bank} />
          <Line name="Reference" value={order.orderId.length > 16 ? `${order.orderId.slice(0, 8)}…${order.orderId.slice(-4)}` : order.orderId} mono icon="copy" onPress={() => copy(order.orderId, 'The reference is copied.')} testID="buy-reference" />
        </View>
        <Words as="detail" muted>
          {`Do not send it again. Look in your bank app whether it went out or came back. If it went out and no ${code} comes, write to support with the reference.`}
        </Words>
      </State>
    );
  }

  if (step === 'done' && order) {
    return (
      <State
        title="Buy with naira"
        on="teal"
        testID="buy-done"
        shout="It has arrived"
        foot={<Button label="Done" onPress={leave} testID="buy-home" />}
      >
        <Figure size={small ? 84 : 120} unit={code}>{coins(order.amountStableCoin, coin)}</Figure>
        <View>
          <Line name="You paid" value={naira(order.amountNgn)} />
          {rate ? <Line name="Rate" value={`${naira(rate)} for 1 ${code}`} /> : null}
        </View>
      </State>
    );
  }

  if (step === 'expired' && order) {
    return (
      <State
        title="Buy with naira"
        onBack={leave}
        testID="buy-expired"
        shout="This order is over"
        words="No transfer came in time. Nothing was charged."
        foot={
          <>
            <Button label="Start a new order" onPress={resetOrder} testID="buy-new" />
            <Button outline label="Back to Home" onPress={leave} testID="buy-home" />
          </>
        }
      >
        {/* The account is still among the last ones in their bank app. */}
        <Note tone="bad" testID="buy-do-not-send">{`Do not send money to ${order.accountNumber}, ${order.bankName}, any more.`}</Note>
        <Words as="detail" muted>Did you send it already? It is not lost. Start a new order, and it is matched to it or sent back.</Words>
      </State>
    );
  }

  if (step === 'failed') {
    return (
      <State
        title="Buy with naira"
        onBack={leave}
        testID="buy-failed"
        shout="This order did not work out"
        words={
          order?.paidClaimed
            ? 'It is closed. If you sent the transfer already, your money is not lost: write to support with the reference.'
            : 'It is closed, and its account is not used any more. You can start a new one when you like.'
        }
        foot={
          <>
            <Button label="Start a new order" onPress={resetOrder} testID="buy-new" />
            <Button outline label="Back to Home" onPress={leave} testID="buy-home" />
          </>
        }
      >
        {order?.paidClaimed ? (
          <View>
            <Line name="Amount" value={naira(order.amountNgn)} />
            <Line name="To" value={bank} />
            <Line name="Reference" value={order.orderId.length > 16 ? `${order.orderId.slice(0, 8)}…${order.orderId.slice(-4)}` : order.orderId} mono icon="copy" onPress={() => copy(order.orderId, 'The reference is copied.')} testID="buy-reference" />
          </View>
        ) : null}
      </State>
    );
  }

  if (step === 'confirm') {
    return (
      <Screen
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
          <Words as="heading">You get</Words>
          <Figure size={small ? 84 : 120} unit={code} testID="buy-gets">{coins(youGet, coin)}</Figure>
          <View style={styles.above}>
            <Line name="You send" value={naira(ngn)} />
            {rate ? <Line name="Rate" value={`${naira(rate)} for 1 ${code}`} /> : null}
            <Line name="Into" value="Your spending account" />
          </View>
          <Words as="detail" muted style={styles.above}>
            Next you see a bank account to send the naira to. The rate holds until the order’s time is over.
          </Words>
        </Block>
      </Screen>
    );
  }

  return (
    <Screen
      testID="buy-form"
      keyboard
      head={<Head title="Buy with naira" />}
      footOn="sand"
      foot={
        <View style={styles.foot}>
          {error ? <Note tone="bad" testID="buy-error">{error}</Note> : null}
          <Button label={ngn > 0 ? 'Go on' : 'Type an amount'} disabled={rateState !== 'ready' || ngn <= 0} onPress={() => setStep('confirm')} testID="buy-continue" />
        </View>
      }
    >
      <Block on="sand">
        <Words as="heading">You pay</Words>
        <TypedNaira value={amountNGN} onChange={(t) => setAmountNGN(t.replace(/[^\d]/g, ''))} label="Amount in naira" testID="buy-amount" />
        <Quick amounts={QUICK_AMOUNTS} onPick={(q) => setAmountNGN(String(q))} />
        {/* One coin needs no choice. */}
        {BUYABLE_COINS.length > 1 ? (
          <Pill options={BUYABLE_COINS.map((c) => c.toUpperCase())} value={code} onChange={(next) => setCoin(next.toLowerCase() as NairaCoin)} label="What you get" style={styles.above} />
        ) : null}
        <View style={styles.above}>
          <Rate state={rateState} words={rate ? `${naira(rate)} for 1 ${code}` : ''} again={() => void loadRate()} />
          {rateState === 'ready' && youGet > 0 ? <Line name="You get" value={`${coins(youGet, coin)} ${code}`} testID="buy-you-get" /> : null}
        </View>
        <Words as="detail" muted style={styles.above}>You pay by bank transfer, from any Nigerian bank app.</Words>
      </Block>
    </Screen>
  );
}

const styles = StyleSheet.create({
  foot: { gap: 12 },
  above: { marginTop: 8 },
  across: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  grow: { flex: 1 },
  copied: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 56 },
});
