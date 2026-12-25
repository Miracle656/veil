/**
 * Buy airtime with crypto from this wallet.
 *
 * Screens b1–b5 of the design.
 *
 * ## This is the mirror image of the onramp, and that is the point
 *
 * Buying crypto hands the user a bank account and sends them to their bank app;
 * nothing is signed. Airtime is the reverse — the deposit is crypto *leaving*
 * this wallet — so it is signed, with a passkey, and it never leaves the app.
 * That is why it is the better of the two flows and why it ships first.
 *
 * ## The order of operations is not arbitrary
 *
 * `payBill` reserves the order and locks the rate, and returns the address to
 * pay. Only then is anything spent. Reserving first means a failure to reserve
 * costs nothing, and the amount we send is the amount the order was quoted at.
 *
 * ## Underpayment is not a failed order
 *
 * Linq settles at whatever actually arrives, converted at the locked rate —
 * "this is a manual deposit by design". So sending less than quoted buys *less
 * airtime*, silently. The amount sent is therefore taken from the order rather
 * than re-derived from anything on screen.
 *
 * ## The refund address matters most when everything has already gone wrong
 *
 * If the biller rejects the top-up after the deposit lands, the crypto comes
 * back to `refundAddress`. It must be an address the user controls, and a
 * classic `G…` one — a classic payment cannot name a contract. That is the
 * fee-payer account, whose balances the holdings list already shows as part of
 * this wallet.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Block, Button, Field, Figure, Head, Hairline, IconButton, Line, Note, Pill, Row, Screen, SmallButton, useMeasures, Words } from '../components/kit';
import { coins, copy, naira, Quick, Rate, RealMoneyOnly, State, TypedNaira } from '../components/naira/parts';
import { useBack } from '../components/naira/useBack';
import { when } from '../components/money/words';
import { plainOrderStatus } from '../components/NairaOrderHistory';
import { SavedRecipients, SaveRecipientSwitch } from '../components/SavedRecipients';
import { useWallet } from '../components/WalletProvider';
import { useNetwork } from '../hooks/useNetwork';
import { useSavedRecipients } from '../hooks/useSavedRecipients';
import { pickContactNumber } from '../lib/pickContact';
import { errorMessage } from '../lib/errorMessage';
import { getAssetIssuer } from '../lib/assets';
import { getFeePayerAddress } from '../lib/activity';
import { NotEnoughToSend, orderNoted, payOrder, previewSpendFee, settleOrder } from '../services/orderPay';
import { AIRTIME_FEE_FREE_LINE, AIRTIME_FEE_FREE_VALUE, isAirtimeFeeFree } from '../lib/airtimeFee';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import type { PlatformFee } from '../lib/platformFee';
import {
  getCustomerRef,
  isNairaVerified,
  getOnrampRate,
  payBill,
  type NairaCoin,
} from '../lib/onramp';
import {
  validateIdentifierBeforeConfirm,
} from '../lib/billCategories';
import {
  getBillOrders,
  recheckPendingBillOrders,
  saveBillOrder,
  updateBillOrderStatus,
  type PersistedBillOrder,
} from '../lib/billOrders';
import { BillPoller, MAX_CONSECUTIVE_POLL_ERRORS } from '../lib/billPolling';

type Step = 'form' | 'confirm' | 'paying' | 'done' | 'failed' | 'unconfirmed' | 'lost';

const QUICK_AMOUNTS = [200, 500, 1000, 2000];

/**
 * Nigerian mobile prefixes, so the network is detected rather than asked for.
 *
 * Detection is a *suggestion*: numbers are ported, and a ported number sent to
 * the wrong biller is a failed vend. So the picker stays visible and editable,
 * and the hint says where the guess came from.
 */
const PREFIXES: Record<string, string[]> = {
  MTN: ['0803', '0806', '0703', '0706', '0813', '0816', '0810', '0814', '0903', '0906', '0913', '0916'],
  AIRTEL: ['0802', '0808', '0708', '0812', '0701', '0902', '0901', '0904', '0907', '0912'],
  GLO: ['0805', '0807', '0705', '0815', '0811', '0905', '0915'],
  '9MOBILE': ['0809', '0818', '0817', '0909', '0908'],
};

const NETWORKS = Object.keys(PREFIXES);
/** The same, as they are written. */
const NETWORK_NAMES = ['MTN', 'Airtel', 'Glo', '9mobile'] as const;

function detectNetwork(phone: string): string | null {
  const p = phone.replace(/\D/g, '');
  if (p.length < 4) return null;
  const prefix = p.slice(0, 4);
  for (const [network, list] of Object.entries(PREFIXES)) {
    if (list.includes(prefix)) return network;
  }
  return null;
}

export default function AirtimeScreen() {
  const router = useRouter();
  const { small } = useMeasures();
  const { wallet } = useWallet();

  const { networkName } = useNetwork();
  const mainnetOnly = networkName !== 'mainnet';

  const [step, setStep] = useState<Step>('form');
  const [error, setError] = useState<string | null>(null);

  const [provider, setProvider] = useState<string>('MTN');
  const [providerTouched, setProviderTouched] = useState(false);
  const [phone, setPhone] = useState('');
  const [saveForNextTime, setSaveForNextTime] = useState(false);
  const savedPhones = useSavedRecipients('phone');
  const savePhoneRecipient = savedPhones.save;
  const [amountNGN, setAmountNGN] = useState('');
  const [coin, setCoin] = useState<NairaCoin>('usdc');

  const [rate, setRate] = useState<number | null>(null);
  const [rateState, setRateState] = useState<'loading' | 'ready' | 'failed'>('loading');

  const [customerRef, setCustomerRef] = useState<string | null>(null);
  const [refundAddress, setRefundAddress] = useState<string | null>(null);

  const [orderId, setOrderId] = useState<string | null>(null);
  const [payHash, setPayHash] = useState<string | null>(null);
  const [accountHolderName, setAccountHolderName] = useState<string | null>(null);
  const [prepaidToken, setPrepaidToken] = useState<string | null>(null);
  const [recentOrders, setRecentOrders] = useState<PersistedBillOrder[]>([]);
  const [isRechecking, setIsRechecking] = useState(false);
  // Shown before the passkey, never after. A charge a user only finds in
  // their history is a surprise, not a fee — and `previewSpendFee` decides it
  // exactly the way `payOrder` will, so the number shown is the number
  // taken. Null when nothing will be charged, which is the usual case: money
  // spent from the Veil smart wallet is free.
  const [veilFee, setVeilFee] = useState<PlatformFee | null>(null);
  // Veil's own fee on airtime is waived until 31 December 2026. Decided once
  // per visit so the preview and the payment cannot disagree across midnight.
  const feeFree = useRef(isAirtimeFeeFree()).current;
  const [spent, setSpent] = useState<number | null>(null);
  const [waitingForPasskey, setWaitingForPasskey] = useState(false);

  const pollerRef = useRef<BillPoller | null>(null);
  const [pollErrorCount, setPollErrorCount] = useState(0);
  const [unconfirmedReason, setUnconfirmedReason] = useState<'error' | 'timeout' | null>(null);

  const refreshOrders = useCallback(async () => {
    try {
      const orders = await getBillOrders();
      setRecentOrders(orders);
    } catch (err) {
      console.warn('[airtime] failed to load recent bill orders:', errorMessage(err));
    }
  }, []);

  const handleRecheckOrders = useCallback(async () => {
    setIsRechecking(true);
    try {
      const updated = await recheckPendingBillOrders();
      setRecentOrders(updated);
    } catch (err) {
      console.warn('[airtime] recheck pending bill orders failed:', errorMessage(err));
    } finally {
      setIsRechecking(false);
    }
  }, []);

  // Re-check non-terminal orders on open so pending orders resolve rather
  // than staying pending forever.
  useEffect(() => {
    void handleRecheckOrders();
  }, [handleRecheckOrders]);

  const detected = detectNetwork(phone);
  // A detected network wins until the user overrides it. Ported numbers are why
  // the override exists at all.
  useEffect(() => {
    if (detected && !providerTouched) setProvider(detected);
  }, [detected, providerTouched]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [addr, ref] = await Promise.all([
        getFeePayerAddress().catch(() => null),
        getCustomerRef().catch(() => null),
      ]);
      if (cancelled) return;
      setRefundAddress(addr);
      setCustomerRef(ref);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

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

  // Poll the vend result using BillPoller for bounded wait and error recovery
  useEffect(() => {
    if (!orderId || !customerRef || step !== 'paying' || !payHash) return;

    const poller = new BillPoller(
      customerRef,
      orderId,
      {
        onDone: async (status) => {
          const token = status?.token ?? status?.prepaidToken;
          if (token) setPrepaidToken(token);
          await updateBillOrderStatus(orderId, status?.status ?? 'completed', token);
          void refreshOrders();
          setStep('done');
        },
        onFailed: async (status) => {
          await updateBillOrderStatus(orderId, status?.status ?? 'failed');
          void refreshOrders();
          setStep('failed');
        },
        onUnconfirmed: (reason) => {
          setUnconfirmedReason(reason);
          setStep('unconfirmed');
        },
        onErrorCountChange: (count) => setPollErrorCount(count),
      },
    );
    pollerRef.current = poller;
    poller.start();
    return () => {
      if (pollerRef.current) {
        pollerRef.current.stop();
        pollerRef.current = null;
      }
    };
  }, [orderId, customerRef, step, payHash, refreshOrders]);

  const ngn = Number(amountNGN.replace(/[^\d]/g, '')) || 0;
  const code = coin.toUpperCase();
  const cost = rate && ngn > 0 ? ngn / rate : 0;

  // Only on the confirm step: it reads two balances, and doing that on every
  // keystroke of the amount field would be a request per digit.
  useEffect(() => {
    if (step !== 'confirm' || cost <= 0) return;
    let cancelled = false;
    void (async () => {
      const issuer = coin === 'usdc' ? getAssetIssuer('USDC', 'mainnet') : null;
      const fee = await previewSpendFee({
        amount: String(cost),
        ...(issuer ? { asset: { code: 'USDC', issuer } } : {}),
        noVeilFee: feeFree,
      }).catch(() => null);
      if (!cancelled) setVeilFee(fee);
    })();
    return () => {
      cancelled = true;
    };
  }, [step, cost, coin, feeFree]);
  const phoneDigits = phone.replace(/\D/g, '');

  /**
   * The one-time NIN check, which this screen never used to ask for.
   *
   * Linq refuses a bill from an unverified customer, so the old path let
   * someone fill in a phone number and an amount, tap through to confirm, and
   * meet "customer … has not completed KYC" at the moment they expected a
   * payment — which is the worst place to learn a rule exists. The check now
   * happens before the summary, and `/verify` is handed enough to bring them
   * back to exactly this airtime purchase.
   */
  const chooseContact = useCallback(async () => {
    const picked = await pickContactNumber();
    if (picked.ok) {
      setPhone(picked.phone);
      setError(null);
      return;
    }
    // A cancel is a decision, not a failure, and gets no message.
    if (picked.reason !== 'cancelled') setError(picked.message);
  }, []);

  const continueFromForm = useCallback(async () => {
    // Validate before the confirm step, naming the specific problem
    const validation = await validateIdentifierBeforeConfirm('airtime', phone, { provider });
    if (!validation.valid) {
      setError(validation.error ?? 'Please check the phone number.');
      return;
    }
    setError(null);
    if (validation.accountHolderName) {
      setAccountHolderName(validation.accountHolderName);
    }
    if (validation.normalizedId) {
      setPhone(validation.normalizedId);
    }

    if (await isNairaVerified()) {
      setStep('confirm');
      return;
    }
    router.push({
      pathname: '/verify',
      params: {
        returnTo: '/airtime',
        label: 'Airtime',
        summary: `Airtime · ₦${ngn.toLocaleString('en-NG')} to ${phone}`,
      },
    });
  }, [router, ngn, phone, provider]);

  /** Goes on with an order that is paid: its payment was confirmed late, or after the app was closed. */
  const goOn = useCallback(async (paidOrder: string, hash: string) => {
    const kept = (await getBillOrders()).find((one) => one.orderId === paidOrder);
    if (kept) {
      setProviderTouched(true);
      setProvider(kept.provider);
      setPhone(kept.identifier);
      setAmountNGN(String(kept.amount));
      if (kept.asset === 'usdc' || kept.asset === 'xlm') setCoin(kept.asset);
      if (kept.amountCrypto !== undefined) setSpent(kept.amountCrypto);
    }
    setError(null);
    setWaitingForPasskey(false);
    setOrderId(paidOrder);
    setPayHash(hash);
    setStep('paying');
    void orderNoted('airtime', hash);
  }, []);

  // A payment that was sent and not confirmed, here or before the app was closed: nothing else is offered until it is known.
  useEffect(() => {
    if (mainnetOnly || (step !== 'lost' && step !== 'form')) return;
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const found = await settleOrder('airtime').catch(() => null);
      if (!here) return;
      if (found?.is === 'went-through') return void goOn(found.orderId, found.hash);
      if (found?.is === 'not-yet') setStep('lost');
      if (step !== 'lost') return;
      if (found?.is === 'did-not') {
        setError('Your payment did not go through, and nothing left your wallet. You can pay again.');
        return setStep('form');
      }
      if (found?.is === 'nothing') return setStep('form');
      timer = setTimeout(() => void ask(), 4_000);
    };
    void ask();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [step, mainnetOnly, goOn]);

  const pay = useCallback(async () => {
    if (!customerRef || !refundAddress || !rate) return;
    setStep('paying');
    setError(null);
    setPollErrorCount(0);
    setUnconfirmedReason(null);
    try {
      // Before another order is made: what became of the last one.
      const before = await settleOrder('airtime');
      if (before.is === 'not-yet') return setStep('lost');
      if (before.is === 'went-through') return void goOn(before.orderId, before.hash);
      // Reserve first, spend second. A reservation that fails costs nothing;
      // a spend with no order behind it is money sent to an address that was
      // never expecting it.
      const amountStableCoin = Number((ngn / rate).toFixed(7));
      const order = await payBill({
        customerRef,
        billCategory: 'airtime',
        provider,
        customerId: phoneDigits,
        amountNgn: ngn,
        amountStableCoin,
        rate,
        coin,
        refundAddress,
      });
      setOrderId(order.id);
      setSpent(amountStableCoin);

      // Persist the bill order locally so it survives app restarts and re-queries
      await saveBillOrder({
        orderId: order.id,
        customerRef,
        category: 'airtime',
        provider,
        identifier: phoneDigits,
        amount: ngn,
        amountCrypto: amountStableCoin,
        asset: coin,
        status: 'pending',
        time: Date.now(),
      }).catch((saveErr) => {
        console.warn('[airtime] failed to persist bill order:', errorMessage(saveErr));
      });
      void refreshOrders();

      setWaitingForPasskey(true);
      const issuer = coin === 'usdc' ? getAssetIssuer('USDC', 'mainnet') : null;
      const paid = await payOrder({
        kind: 'airtime',
        orderId: order.id,
        network: 'mainnet',
        to: order.wallet,
        // From the order, not from the screen: Linq settles at whatever
        // arrives, so an amount that drifted would quietly buy less airtime.
        amount: String(amountStableCoin),
        ...(issuer ? { asset: { code: 'USDC', issuer } } : {}),
        deploy: wallet.deploy,
        noVeilFee: feeFree,
      });
      setWaitingForPasskey(false);
      if (paid.is === 'not-yet') return setStep('lost');
      setPayHash(paid.hash);
      void orderNoted('airtime', paid.hash);
      if (saveForNextTime) {
        void savePhoneRecipient({ kind: 'phone', phoneNumber: phoneDigits, network: provider }).catch(
          () => undefined
        );
        setSaveForNextTime(false);
      }
    } catch (err) {
      setWaitingForPasskey(false);
      // Back to the confirmation with the order intact and no red error: the
      // user simply chose not to authorise, and no crypto left the wallet.
      if (isPasskeyCancellation(err)) {
        setError(null);
        setStep('confirm');
        return;
      }
      if (err instanceof NotEnoughToSend) {
        setError(
          `This wallet holds ${err.available.toLocaleString('en-US', { maximumFractionDigits: 7 })} ${code}, less than this top-up needs.`,
        );
      } else {
        setError(errorMessage(err));
      }
      setStep('confirm');
    }
  }, [
    customerRef,
    refundAddress,
    rate,
    ngn,
    provider,
    phoneDigits,
    coin,
    wallet.deploy,
    code,
    saveForNextTime,
    savePhoneRecipient,
    feeFree,
    refreshOrders,
    goOn,
  ]);

  // Stop polling on unmount
  useEffect(() => {
    return () => {
      if (pollerRef.current) {
        pollerRef.current.stop();
        pollerRef.current = null;
      }
    };
  }, []);

  const money = (amount: number) => `${coins(amount, coin)} ${code}`;
  const reference = orderId ? orderId.slice(0, 8).toUpperCase() : null;
  const leave = () => (router.canGoBack?.() ? router.back() : router.replace('/'));
  const startAgain = () => {
    setStep('form');
    setAmountNGN('');
    setOrderId(null);
    setPayHash(null);
    setSpent(null);
    setPrepaidToken(null);
    setError(null);
    setPollErrorCount(0);
    setUnconfirmedReason(null);
    void loadRate();
    void refreshOrders();
  };
  const toForm = useCallback(() => setStep('form'), []);
  useBack(step === 'confirm' ? toForm : null);

  if (mainnetOnly) {
    return (
      <RealMoneyOnly title="Airtime" shout="Airtime is bought with real money" testID="airtime-real-money">
        There is no airtime for test money. On the main network you type a Nigerian number and an amount, and pay with your USDC or XLM.
      </RealMoneyOnly>
    );
  }

  if (step === 'confirm' || step === 'paying') {
    const paying = step === 'paying';
    return (
      <Screen
        head={<Head title="Airtime" onBack={paying ? leave : toForm} />}
        footOn="sand"
        foot={
          <View style={styles.foot}>
            {error ? <Note tone="bad" testID="airtime-error">{error}</Note> : null}
            <Button
              label={!paying ? 'Pay with your passkey' : waitingForPasskey ? 'Waiting for your passkey' : payHash ? 'Waiting for the top-up' : 'Preparing the order'}
              busy={paying}
              onPress={() => void pay()}
              testID="airtime-pay"
            />
          </View>
        }
      >
        <Block on="sand" testID={paying ? 'airtime-paying' : 'airtime-confirm'}>
          <Words as="heading">{paying ? 'On its way' : 'Check it'}</Words>
          <Words style={styles.above}>{`${naira(ngn)} airtime to ${phoneDigits} costs`}</Words>
          <Figure size={small ? 84 : 120} unit={code} testID="airtime-cost">
            {coins(spent ?? cost, coin)}
          </Figure>
          <View style={styles.lines}>
            <Line name="Phone" value={phoneDigits} />
            <Line name="Network" value={provider} />
            {accountHolderName ? <Line name="Account holder" value={accountHolderName} /> : null}
            <Line name="Paid from" value={`Your ${code}`} />
            <Line name="Network fee" value="A little XLM" />
            {feeFree ? <Line name="Veil fee" value={AIRTIME_FEE_FREE_VALUE} /> : veilFee ? <Line name="Veil fee" value={`${veilFee.amount} ${veilFee.assetCode}`} /> : null}
          </View>
          {paying ? (
            <Words as="detail" muted live testID="airtime-wait-text" style={styles.above}>
              {waitingForPasskey
                ? 'Your face, finger or phone’s PIN.'
                : pollErrorCount > 0
                  ? `Veil could not ask how it stands. It tries again (${pollErrorCount} of ${MAX_CONSECUTIVE_POLL_ERRORS}).`
                  : payHash
                    ? `It is paid. ${provider} is putting ${naira(ngn)} on ${phoneDigits}.`
                    : 'Nothing is paid yet.'}
            </Words>
          ) : (
            <>
              <Hairline />
              <SaveRecipientSwitch value={saveForNextTime} onChange={setSaveForNextTime} />
              <Words as="detail" muted>{`If ${provider} cannot complete it, the whole amount comes back to this wallet.`}</Words>
            </>
          )}
        </Block>
      </Screen>
    );
  }

  if (step === 'done') {
    return (
      <State
        title="Airtime"
        on="teal"
        testID="airtime-done-screen"
        shout="Airtime sent"
        words={`${naira(ngn)} is on ${phoneDigits}. It usually shows on the phone within a minute.`}
        foot={
          <>
            <Button label="Done" onPress={leave} testID="airtime-done" />
            <Button outline label="Buy again" onPress={startAgain} testID="airtime-again" />
          </>
        }
      >
        <View style={styles.lines}>
          <Line name="Network" value={provider} />
          <Line name="You spent" value={money(spent ?? cost)} />
          {reference ? <Line name="Reference" value={reference} /> : null}
          {prepaidToken ? <Line name="Token" value={prepaidToken} mono icon="copy" onPress={() => copy(prepaidToken, 'The token is copied.')} testID="success-prepaid-token-card" /> : null}
        </View>
      </State>
    );
  }

  if (step === 'failed') {
    return (
      <State
        title="Airtime"
        testID="airtime-failed-screen"
        shout="No airtime came"
        words={`${provider} did not complete it. Your ${money(spent ?? cost)} is on its way back to this wallet, usually within a few minutes. There is nothing you have to do.`}
        foot={
          <>
            <Button label="Try again" onPress={startAgain} testID="airtime-try-again" />
            <Button outline label="Back to Home" onPress={leave} />
          </>
        }
      >
        <View style={styles.lines}>
          <Line name="Phone" value={phoneDigits} />
          {reference ? <Line name="Reference" value={reference} /> : null}
        </View>
      </State>
    );
  }

  if (step === 'lost') {
    return (
      <State
        title="Airtime"
        testID="airtime-lost-screen"
        shout="Not known yet"
        words="Your payment was sent, and nobody has confirmed it yet. Do not pay again: Veil keeps asking, and goes on by itself."
        foot={<Button label="Back to Home" onPress={leave} />}
      />
    );
  }

  if (step === 'unconfirmed') {
    return (
      <State
        title="Airtime"
        testID="airtime-unconfirmed-screen"
        shout="Not known yet"
        words={
          unconfirmedReason === 'error'
            ? `Veil asked ${MAX_CONSECUTIVE_POLL_ERRORS} times and got no answer. Your top-up may already have arrived.`
            : `${provider} is taking longer than usual to confirm it. Your top-up may already have arrived.`
        }
        foot={
          <>
            <Button
              label={isRechecking ? 'Asking' : 'Ask again'}
              busy={isRechecking}
              onPress={() => {
                if (!pollerRef.current || isRechecking) return;
                setIsRechecking(true);
                void pollerRef.current.manualCheck().then((result) => {
                  setIsRechecking(false);
                  if (result === 'done') setStep('done');
                  else if (result === 'failed') setStep('failed');
                  else if (result === 'error') setUnconfirmedReason('error');
                  else setUnconfirmedReason('timeout');
                });
              }}
              testID="airtime-check-again-btn"
            />
            <Button outline label="Back to Home" onPress={leave} />
          </>
        }
      >
        <View style={styles.lines}>
          <Line name="Left this wallet" value={money(spent ?? cost)} />
          <Line name="For" value={`${naira(ngn)} on ${phoneDigits}`} />
          <Line name="Network" value={provider} />
          {reference ? <Line name="Reference" value={reference} /> : null}
        </View>
        <Words as="detail" muted>
          Do not pay again yet. Look at the balance of that phone, or ask its owner. If nothing came, write to support with the reference.
        </Words>
      </State>
    );
  }

  return (
    <Screen
      testID="airtime-form"
      keyboard
      head={<Head title="Airtime" />}
      footOn="sand"
      foot={
        <View style={styles.foot}>
          {error ? <Note tone="bad" testID="airtime-error">{error}</Note> : null}
          <Button
            label={ngn <= 0 ? 'Type an amount' : !phone.trim() ? 'Type the number' : 'Go on'}
            disabled={!phone.trim() || ngn <= 0 || rateState !== 'ready'}
            onPress={() => void continueFromForm()}
            testID="airtime-continue-btn"
          />
        </View>
      }
    >
      <Block on="sand">
        <TypedNaira value={amountNGN} onChange={(t) => setAmountNGN(t.replace(/[^\d]/g, ''))} label="Amount in naira" testID="airtime-amount-input" />
        <Quick amounts={QUICK_AMOUNTS} onPick={(q) => setAmountNGN(String(q))} />
        <Field
          label="Phone number"
          placeholder="0803 512 4471"
          value={phone}
          onChange={(t) => setPhone(t.replace(/[^\d]/g, '').slice(0, 11))}
          input={{ keyboardType: 'number-pad', maxLength: 16 }}
          before={<Words muted>To</Words>}
          // Nobody remembers the number they are topping up. It is almost always somebody else's.
          after={<IconButton icon="person" label="Choose from your contacts" onPress={() => void chooseContact()} testID="airtime-contacts" />}
          style={styles.phone}
          testID="airtime-phone-input"
        />
        <SavedRecipients
          choices={savedPhones.recipients.map((item) => ({ key: item.phoneNumber, label: item.network, detail: item.phoneNumber }))}
          onPick={(key) => {
            const item = savedPhones.recipients.find((entry) => entry.phoneNumber === key);
            if (!item) return;
            setPhone(item.phoneNumber);
            setProvider(item.network);
            setProviderTouched(true);
          }}
          onRemove={(key) => {
            const item = savedPhones.recipients.find((entry) => entry.phoneNumber === key);
            if (item) void savedPhones.remove(item).catch(() => undefined);
          }}
        />
        <Pill
          fill
          options={NETWORK_NAMES}
          value={NETWORK_NAMES[Math.max(0, NETWORKS.indexOf(provider))]}
          onChange={(name) => {
            setProvider(NETWORKS[NETWORK_NAMES.indexOf(name)]);
            setProviderTouched(true);
          }}
          label="Mobile network"
          testID="airtime-network"
        />
        <Words as="detail" muted style={styles.above}>
          {detected
            ? `${detected} number, by its first digits.${providerTouched && provider !== detected ? ` It is sent to ${provider}.` : ''}`
            : 'Numbers move between networks, so look that it is the right one.'}
        </Words>
        <View style={styles.across}>
          <Words as="label" style={styles.grow}>Pay with</Words>
          <Pill options={['USDC', 'XLM'] as const} value={code as 'USDC' | 'XLM'} onChange={(next) => setCoin(next.toLowerCase() as NairaCoin)} label="Pay with" testID="airtime-coin" />
        </View>
        <Rate state={rateState} words={rate ? `${naira(rate)} for 1 ${code}` : ''} again={() => void loadRate()} />
        {rateState === 'ready' && cost > 0 ? <Line name="It costs" value={money(cost)} testID="airtime-costs" /> : null}
        {feeFree ? (
          <Words as="detail" muted testID="airtime-fee-free" style={styles.above}>
            {AIRTIME_FEE_FREE_LINE}
          </Words>
        ) : null}
        <Recent orders={recentOrders} asking={isRechecking} onAsk={() => void handleRecheckOrders()} />
      </Block>
    </Screen>
  );
}

/** What was bought before, and how it stands. One that is still under way can be asked for again. */
function Recent({ orders, asking, onAsk }: { orders: PersistedBillOrder[]; asking: boolean; onAsk: () => void }) {
  const mine = orders.filter((order) => order.category === 'airtime').slice(0, 5);
  if (!mine.length) return null;
  const open = mine.some((order) => plainOrderStatus(order.status).tone === 'pending');
  return (
    <View style={styles.recent} testID="airtime-recent">
      <View style={styles.across}>
        <Words as="heading" style={styles.grow}>Bought before</Words>
        {open ? <SmallButton outline label={asking ? 'Asking' : 'Ask again'} busy={asking} onPress={onAsk} testID="airtime-recheck" /> : null}
      </View>
      {mine.map((order, i) => (
        <Row key={order.orderId} first={!i} name={`${order.provider} ${order.identifier}`} detail={`${plainOrderStatus(order.status).label}, ${when(order.time)}`} sum={naira(order.amount)} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  foot: { gap: 12 },
  phone: { marginTop: 14, marginBottom: 12 },
  above: { marginTop: 8 },
  lines: { marginTop: 8 },
  across: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, marginTop: 4 },
  grow: { flex: 1 },
  recent: { marginTop: 20 },
});
