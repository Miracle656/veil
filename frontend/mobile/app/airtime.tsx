/**
 * Airtime for a Nigerian number, paid from this wallet.
 *
 * Nothing is spent before there is an order: `payBill` reserves it, fixes the rate and
 * gives the address to pay, and the payment is the amount of that order. A smaller one
 * would buy less airtime.
 *
 * The refund address is the spending account (`G…`): a classic payment cannot name a
 * contract, and an order that fails after it was paid sends the money back there.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Block, Button, Field, Head, IconButton, Keypad, Line, Note, Pill, Row, Screen, SmallButton, Words } from '../components/kit';
import { NotConnected } from '../components/naira/NotConnected';
import { coins, feeWords, KeyedNaira, localPhone, naira, Quick, Rate, RealMoneyOnly, Reference, State, StepFigure } from '../components/naira/parts';
import { useBack } from '../components/naira/useBack';
import { when } from '../components/money/words';
import { nameOfNetwork, plainOrderStatus } from '../components/naira/words';
import { SavedRecipients, SaveRecipientSwitch } from '../components/SavedRecipients';
import { useWallet } from '../components/WalletProvider';
import { useNetwork } from '../hooks/useNetwork';
import { useSavedRecipients } from '../hooks/useSavedRecipients';
import { pickContactNumber } from '../lib/pickContact';
import { errorMessage } from '../lib/errorMessage';
import { getAssetIssuer } from '../lib/assets';
import { getFeePayerAddress } from '../lib/activity';
import { loadHoldings } from '../lib/holdings';
import { getWalletAddress } from '../lib/walletStore';
import { NotEnoughToSend, orderNoted, payOrder, previewSpendFee, settleOrder } from '../services/orderPay';
import { AIRTIME_FEE_FREE_LINE, AIRTIME_FEE_FREE_VALUE, isAirtimeFeeFree } from '../lib/airtimeFee';
import { USUAL_FEE, firstFee } from '../lib/feeSaid';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import type { PlatformFee } from '../lib/platformFee';
import {
  getBillStatus,
  getCustomerRef,
  isNairaKycMismatch,
  isNairaVerified,
  getOnrampRate,
  notChecked,
  payBill,
  setNairaKycMismatch,
  type NairaCoin,
} from '../lib/onramp';
import {
  validateIdentifierBeforeConfirm,
} from '../lib/billCategories';
import {
  forgetBillOrder,
  getBillOrder,
  getBillOrders,
  isBillOrderAsked,
  noteBillPaid,
  recheckPendingBillOrders,
  saveBillOrder,
  updateBillOrderStatus,
  type PersistedBillOrder,
} from '../lib/billOrders';
import { isPurchaseOver, purchaseStand, type PurchaseStand } from '../lib/orderStand';
import { withTimeLimit } from '../shared/lib/txUnconfirmed';

/** `amount`, `number`, `check`; then `open` while a paid order is asked about, `over`, or `lost` when nobody confirmed the payment. */
type Step = 'amount' | 'number' | 'check' | 'open' | 'over' | 'lost';

const POLL_MS = 10_000;
/** So many questions without an answer before the page says so. It goes on asking. */
const SILENT_AFTER = 3;
/** The fee is shown before it is signed. When nobody says what it is in this time, there is none. */
const FEE_LIMIT_MS = 10_000;
const DIGITS = 11;
/** An end that is read this soon after the answer before it is told as of now. */
const JUST_NOW_MS = 60_000;

/** How a paid order is told. What has only begun is told as begun, and no time is promised. */
function tell(stand: PurchaseStand, code: string): { heading: string; words: string; meanwhile: string[] } {
  const activity = 'You can close the app. Activity shows how it stands, under “In naira”';
  switch (stand) {
    case 'returning':
      return { heading: 'On its way back', words: `Your ${code} is being sent back.`, meanwhile: [`${activity}, and the ${code} when it is back.`] };
    case 'cancelling':
      return { heading: 'Being cancelled', words: `The order is being cancelled. Your ${code} is not back yet.`, meanwhile: [`${activity}, and the ${code} when it is back.`] };
    case 'failed':
      return { heading: 'The top-up failed', words: `Your ${code} was sent. Veil does not know yet what became of it, and keeps asking.`, meanwhile: [`${activity}.`] };
    default:
      return {
        heading: 'On its way',
        words: stand === 'waiting' ? `Your ${code} is sent. The airtime comes next.` : 'It is under way.',
        meanwhile: ['You can close the app. It goes on by itself, and Activity shows how it stands, under “In naira”.', 'If it takes long, look first at that phone: the airtime may be there already. Do not pay again.'],
      };
  }
}

/** The same in a few words, also for one that is over. */
const shortly = (order: PersistedBillOrder): string => {
  const stand = purchaseStand(order.status);
  return stand === 'done' ? 'the airtime is sent' : stand === 'returned' ? 'it came back' : tell(stand, order.asset.toUpperCase()).heading.toLowerCase();
};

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

const isOpenTopUp = (one: PersistedBillOrder): boolean => one.category === 'airtime' && !!one.txHash && isBillOrderAsked(one);

export default function AirtimeScreen() {
  const router = useRouter();
  const { wallet } = useWallet();

  const { networkName } = useNetwork();
  const mainnetOnly = networkName !== 'mainnet';

  const [step, setStep] = useState<Step>('amount');
  const [error, setError] = useState<string | null>(null);

  const [provider, setProvider] = useState<string>('');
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

  const [stranded, setStranded] = useState(false);

  /** The order that is paid, as this phone keeps it. */
  const [order, setOrder] = useState<PersistedBillOrder | null>(null);
  const [recentOrders, setRecentOrders] = useState<PersistedBillOrder[]>([]);
  const [isRechecking, setIsRechecking] = useState(false);
  // What the button is about: it is shown there, handed to the payment, and no other is
  // signed. Null means nothing will be charged. Undefined: it is being asked for.
  const [veilFee, setVeilFee] = useState<PlatformFee | null | undefined>(undefined);
  // Veil's own fee on airtime is waived until 31 December 2026. Decided once
  // per visit so the preview and the payment cannot disagree across midnight.
  const feeFree = useRef(isAirtimeFeeFree()).current;
  const [busy, setBusy] = useState<null | 'order' | 'passkey'>(null);
  /** What the wallet holds of the coin that is chosen. Null: not read, and then nothing is said about it. */
  const [held, setHeld] = useState<Record<string, number> | null>(null);
  const [silent, setSilent] = useState(false);
  /** Whether this page was asking when the end came: nobody says when it happened. */
  const [seen, setSeen] = useState(false);
  /** When the server last answered about the order. */
  const answeredAt = useRef(0);
  /** The order that was open when the page was opened. Its end is told here, because the question below may bring it. */
  const [openThen, setOpenThen] = useState<string | null>(null);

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
    void getBillOrders()
      .then((orders) => setOpenThen(orders.find(isOpenTopUp)?.orderId ?? null))
      .catch(() => undefined)
      .then(handleRecheckOrders);
  }, [handleRecheckOrders]);

  const detected = detectNetwork(phone);
  // A detected network wins until the user overrides it. Ported numbers are why
  // the override exists at all.
  useEffect(() => {
    if (!providerTouched) setProvider(detected ?? '');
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
      if (mainnetOnly) return;
      try {
        const address = await getWalletAddress();
        if (!address) return;
        const holdings = await loadHoldings(address);
        if (!cancelled) setHeld(Object.fromEntries((['USDC', 'XLM'] as const).map((one) => [one, Number(holdings.find((h) => h.code.toUpperCase() === one)?.balance ?? 0)])));
      } catch {
        // Not read: the payment itself still refuses what is not there.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mainnetOnly]);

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

  // Asked until it was delivered or the money is back, as long as this page is open.
  const openId = step === 'open' ? order?.orderId : undefined;
  useEffect(() => {
    if (!openId || !customerRef) return;
    let here = true;
    let unanswered = 0;
    const ask = async () => {
      try {
        const { status } = await getBillStatus(customerRef, openId);
        if (!here || !status) return;
        const lastAsked = answeredAt.current;
        answeredAt.current = Date.now();
        unanswered = 0;
        setSilent(false);
        setOrder((one) => one && { ...one, status });
        void updateBillOrderStatus(openId, status).then(refreshOrders);
        if (isPurchaseOver(purchaseStand(status), true)) {
          setOrder((one) => one && { ...one, status, endedAt: one.endedAt ?? Date.now() });
          setSeen(Date.now() - lastAsked < JUST_NOW_MS);
          setStep('over');
        }
      } catch {
        unanswered += 1;
        if (here && unanswered >= SILENT_AFTER) setSilent(true);
      }
    };
    void ask();
    const timer = setInterval(() => void ask(), POLL_MS);
    return () => {
      here = false;
      clearInterval(timer);
    };
  }, [openId, customerRef, refreshOrders]);

  const ngn = Number(amountNGN.replace(/[^\d]/g, '')) || 0;
  const code = coin.toUpperCase();
  const cost = rate && ngn > 0 ? ngn / rate : 0;

  // Only on the check: it reads two balances.
  const toPay = step === 'check' && rateState === 'ready' && cost > 0 ? Number(cost.toFixed(7)) : null;
  useEffect(() => {
    if (!toPay) return;
    let cancelled = false;
    setVeilFee(undefined);
    void (async () => {
      const issuer = coin === 'usdc' ? getAssetIssuer('USDC', 'mainnet') : null;
      const fee = await withTimeLimit(
        previewSpendFee({ amount: String(toPay), ...(issuer ? { asset: { code: 'USDC', issuer } } : {}), noVeilFee: feeFree }),
        FEE_LIMIT_MS,
      ).catch(() => null);
      if (!cancelled) setVeilFee(fee);
    })();
    return () => {
      cancelled = true;
    };
  }, [toPay, coin, feeFree]);
  const phoneDigits = phone.replace(/\D/g, '');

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

  /**
   * The check of the NIN comes before the summary: an order of somebody who was never
   * checked is refused, and the moment of paying is the worst place to learn that.
   */
  const toCheck = useCallback(async () => {
    const validation = await validateIdentifierBeforeConfirm('airtime', phone, { provider });
    // First digits that are not in the list are no reason to refuse a number whose network the person chose.
    if (!validation.valid && !(providerTouched && /^0[789]\d{9}$/.test(phoneDigits))) return setError('This is not a Nigerian mobile number. Look at it again.');
    setError(null);
    if (validation.normalizedId) setPhone(validation.normalizedId);
    if (await isNairaKycMismatch().catch(() => false)) return setStranded(true);
    if (await isNairaVerified()) {
      setStep('check');
      // The price that is paid is the one of now.
      return void loadRate();
    }
    router.push({
      pathname: '/verify',
      params: { returnTo: '/airtime', label: 'Airtime', summary: `${naira(ngn)} airtime` },
    });
  }, [router, ngn, phone, phoneDigits, provider, providerTouched, loadRate]);

  /** Shows an order that is paid. */
  const show = useCallback((kept: PersistedBillOrder) => {
    setProviderTouched(true);
    setProvider(kept.provider);
    setPhone(kept.identifier);
    setAmountNGN(String(kept.amount));
    if (kept.asset === 'usdc' || kept.asset === 'xlm') setCoin(kept.asset);
    setError(null);
    setBusy(null);
    setSilent(false);
    setOrder(kept);
    setSeen(false);
    answeredAt.current = 0;
    setStep(isPurchaseOver(purchaseStand(kept.status), true) ? 'over' : 'open');
  }, []);

  /** Goes on with an order that is paid: its payment was confirmed late, or after the app was closed. */
  const goOn = useCallback(async (paidOrder: string, hash: string, fee?: string) => {
    const kept = (await noteBillPaid(paidOrder, hash, fee ? Number(fee) : undefined)) ?? (await getBillOrder(paidOrder));
    await orderNoted('airtime', hash);
    if (kept) return show({ ...kept, txHash: hash });
    setStep('amount');
    setError('Your last payment went through. This phone has no more about its order.');
  }, [show]);

  // A payment that was sent and not confirmed, here or before the app was closed: nothing else is offered until it is known.
  useEffect(() => {
    if (mainnetOnly || (step !== 'lost' && step !== 'amount')) return;
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const found = await settleOrder('airtime').catch(() => null);
      if (!here) return;
      if (found?.is === 'went-through') return void goOn(found.orderId, found.hash, found.fee);
      if (found?.is === 'did-not') await forgetBillOrder(found.orderId).catch(() => undefined);
      if (!here) return;
      if (found?.is === 'not-yet') setStep('lost');
      if (step !== 'lost') return;
      if (found?.is === 'did-not') {
        setError('Your payment did not go through, and nothing left your wallet. You can pay again.');
        void refreshOrders();
        return setStep('amount');
      }
      if (found?.is === 'nothing') return setStep('amount');
      timer = setTimeout(() => void ask(), 4_000);
    };
    void ask();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [step, mainnetOnly, goOn, refreshOrders]);

  const pay = useCallback(async () => {
    if (!customerRef || !refundAddress || !rate || veilFee === undefined) return;
    setBusy('order');
    setError(null);
    let made: string | null = null;
    try {
      // Before another order is made: what became of the last one.
      const before = await settleOrder('airtime');
      if (before.is === 'not-yet') return setStep('lost');
      if (before.is === 'went-through') return void goOn(before.orderId, before.hash, before.fee);
      // Reserve first, spend second. A reservation that fails costs nothing.
      const amountStableCoin = Number((ngn / rate).toFixed(7));
      const reserved = await payBill({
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
      made = reserved.id;
      const kept: PersistedBillOrder = {
        orderId: reserved.id,
        customerRef,
        category: 'airtime',
        provider,
        identifier: phoneDigits,
        amount: ngn,
        amountCrypto: amountStableCoin,
        asset: coin,
        status: 'pending',
        time: Date.now(),
      };
      await saveBillOrder({ ...kept }).catch((saveErr) => {
        console.warn('[airtime] failed to persist bill order:', errorMessage(saveErr));
      });

      setBusy('passkey');
      const issuer = coin === 'usdc' ? getAssetIssuer('USDC', 'mainnet') : null;
      const paid = await payOrder({
        kind: 'airtime',
        orderId: reserved.id,
        network: 'mainnet',
        to: reserved.wallet,
        // The amount of the order: what arrives is what is bought.
        amount: String(amountStableCoin),
        ...(issuer ? { asset: { code: 'USDC', issuer } } : {}),
        deploy: wallet.deploy,
        veilFee,
      });
      // It is sent. From here on the order stays, whatever happens.
      made = null;
      if (paid.is === 'not-yet') return setStep('lost');
      const fee = paid.fee ? Number(paid.fee) : undefined;
      show({ ...kept, txHash: paid.hash, ...(fee && { veilFee: fee }) });
      answeredAt.current = Date.now();
      await noteBillPaid(reserved.id, paid.hash, fee).catch(() => null);
      void orderNoted('airtime', paid.hash);
      if (saveForNextTime) {
        void savePhoneRecipient({ kind: 'phone', phoneNumber: phoneDigits, network: provider }).catch(() => undefined);
        setSaveForNextTime(false);
      }
    } catch (err) {
      // Nothing left the wallet, so this order is nothing that was bought.
      if (made) void forgetBillOrder(made).catch(() => undefined);
      if (isPasskeyCancellation(err)) return setError(null);
      const message = errorMessage(err);
      if (!made && notChecked(message)) {
        await setNairaKycMismatch(true);
        return setStranded(true);
      }
      setError(err instanceof NotEnoughToSend ? `This wallet holds ${err.available.toLocaleString('en-US', { maximumFractionDigits: 7 })} ${code}, less than this top-up needs.` : message);
    } finally {
      setBusy(null);
    }
  }, [customerRef, refundAddress, rate, veilFee, ngn, provider, phoneDigits, coin, wallet.deploy, code, saveForNextTime, savePhoneRecipient, goOn, show]);

  const leave = () => (router.canGoBack?.() ? router.back() : router.replace('/'));
  const startAgain = () => {
    setOpenThen(null);
    setStep('amount');
    setAmountNGN('');
    setOrder(null);
    setError(null);
    setSeen(false);
    void loadRate();
    void refreshOrders();
  };
  const toAmount = useCallback(() => setStep('amount'), []);
  const toNumber = useCallback(() => setStep('number'), []);
  const before = step === 'number' ? toAmount : step === 'check' && !busy ? toNumber : null;
  useBack(before);
  const network = nameOfNetwork(provider);
  const have = held?.[code] ?? null;
  const tooMuch = have !== null && cost > have;
  const undecided = recentOrders.find(isOpenTopUp) ?? recentOrders.find((one) => one.orderId === openThen);

  if (mainnetOnly) {
    return (
      <RealMoneyOnly title="Airtime" shout="Airtime is bought with real money" testID="airtime-real-money">
        There is no airtime for test money. On the main network you type a Nigerian number and an amount, and pay with your USDC or XLM.
      </RealMoneyOnly>
    );
  }

  if (stranded) return <NotConnected title="Airtime" customerRef={customerRef} returnTo="/airtime" testID="airtime-stranded" />;

  if (step === 'check') {
    const ready = rateState === 'ready' && rate !== null;
    return (
      <Screen
        key="check"
        testID="airtime-confirm"
        head={<Head title="Airtime" onBack={busy ? leave : toNumber} />}
        footOn="sand"
        foot={
          <View style={styles.foot}>
            {error ? <Note tone="bad" testID="airtime-error">{error}</Note> : null}
            <Button
              label={busy === 'order' ? 'Making the order' : busy ? 'Waiting for your passkey' : rateState === 'loading' ? 'Asking for the rate' : ready && veilFee === undefined ? 'Asking for the fee' : tooMuch ? `Not enough ${code}` : 'Pay with your passkey'}
              busy={busy !== null}
              // The price and the fee are seen before they are signed.
              disabled={!busy && (!ready || veilFee === undefined || tooMuch || !customerRef || !refundAddress)}
              onPress={() => void pay()}
              testID="airtime-pay"
            />
          </View>
        }
      >
        <Block on="sand">
          <View style={styles.top}>
            <Words as="heading" style={styles.grow}>Check it</Words>
          </View>
          <StepFigure testID="airtime-figure">{naira(ngn)}</StepFigure>
          <View style={styles.lines}>
            {ready ? <Line name="You pay, about" value={feeWords(cost, code)} testID="airtime-cost" /> : null}
            {feeFree ? <Line name="Veil fee" value={AIRTIME_FEE_FREE_VALUE} /> : veilFee === undefined ? <Line name="Veil fee" value="Asking" /> : veilFee ? <Line name="Veil fee" value={feeWords(veilFee.amount, veilFee.assetCode)} testID="airtime-fee" /> : null}
            <Line name="Network fee" value={USUAL_FEE} />
            <Line name="To" value={localPhone(phoneDigits)} />
            <Line name="Network" value={network} />
            <Rate state={rateState} words={rate ? `${naira(rate)} for 1 ${code}` : ''} again={() => void loadRate()} />
          </View>
          <SaveRecipientSwitch value={saveForNextTime} onChange={setSaveForNextTime} />
          <Words as="detail" muted>{`Nothing is paid yet. Airtime cannot be taken back from a phone, so look at the number once more. ${firstFee()}`}</Words>
        </Block>
      </Screen>
    );
  }

  if ((step === 'open' || step === 'over') && order) {
    const stand = purchaseStand(order.status);
    const paid = `${order.asset.toUpperCase()}`;
    const facts = (
      <>
        <Line name="To" value={localPhone(order.identifier)} />
        <Line name="Network" value={nameOfNetwork(order.provider)} />
        {order.amountCrypto ? <Line name="You paid, about" value={feeWords(order.amountCrypto, paid)} testID="airtime-spent" /> : null}
        {order.veilFee ? <Line name="Veil fee" value={feeWords(order.veilFee, paid)} testID="airtime-fee" /> : null}
        {step === 'over' && order.endedAt ? <Line name={seen ? 'When' : 'Known since'} value={when(order.endedAt)} testID="airtime-when" /> : null}
        <Reference of={order.orderId} testID="airtime-reference" />
      </>
    );
    if (stand === 'returned') {
      return (
        <State
          key="over"
          title="Airtime"
          onBack={leave}
          testID="airtime-back"
          shout="It came back"
          words={`No airtime came. Your ${paid} was sent back to your spending account.`}
          foot={
            <>
              <Button label="Buy again" onPress={startAgain} testID="airtime-again" />
              <Button outline label="Back to Home" onPress={leave} testID="airtime-home" />
            </>
          }
        >
          <View>{facts}</View>
        </State>
      );
    }
    if (stand === 'done') {
      return (
        <Screen
          key="over"
          head={<Head title="Airtime" onBack={leave} />}
          footOn="teal"
          foot={
            <View style={styles.foot}>
              <Button label="Done" onPress={leave} testID="airtime-done" />
              <Button outline label="Buy again" onPress={startAgain} testID="airtime-again" />
            </View>
          }
        >
          <Block on="teal" testID="airtime-done-screen">
            <View style={styles.top}>
              <Words as="heading" live style={[styles.ended, styles.grow]}>The airtime is sent</Words>
            </View>
            <StepFigure>{naira(order.amount)}</StepFigure>
            <Words style={styles.above}>{`It is on ${localPhone(order.identifier)} now, or in a moment.`}</Words>
            <View style={styles.above}>{facts}</View>
          </Block>
        </Screen>
      );
    }
    const told = tell(stand, paid);
    return (
      <Screen
        key={`open-${told.heading}`}
        testID="airtime-open"
        head={<Head title="Airtime" onBack={leave} />}
        footOn="sand"
        foot={
          <View style={styles.foot}>
            <Button label="Back to Home" onPress={leave} testID="airtime-home" />
            {stand === 'waiting' || stand === 'moving' ? null : <Button outline label="Buy again" onPress={startAgain} testID="airtime-again" />}
          </View>
        }
      >
        <Block on="sand">
          <View style={styles.top}>
            <Words as="heading" live style={styles.grow} testID="airtime-heading">{told.heading}</Words>
          </View>
          <StepFigure>{naira(order.amount)}</StepFigure>
          <View style={styles.above}>{facts}</View>
          <Words live style={styles.above} testID="airtime-status">{told.words}</Words>
          {silent ? <Words as="detail" muted live>Veil cannot ask how it stands just now. It keeps trying.</Words> : null}
          {told.meanwhile.map((line) => <Words key={line} as="detail" muted style={styles.above}>{line}</Words>)}
        </Block>
      </Screen>
    );
  }

  if (step === 'lost') {
    return (
      <State
        key="lost"
        title="Airtime"
        onBack={leave}
        testID="airtime-lost-screen"
        shout="Not known yet"
        words="Your payment was sent, and nobody has confirmed it yet. Do not pay again: Veil keeps asking, and goes on by itself."
        foot={<Button label="Back to Home" onPress={leave} testID="airtime-home" />}
      >
        <Words as="detail" muted>You can close the app. Veil asks again when you come back to this page.</Words>
      </State>
    );
  }

  if (step === 'number') {
    const whole = phoneDigits.length === DIGITS;
    return (
      <Screen
        key="number"
        testID="airtime-number"
        keyboard
        head={<Head title="Airtime" onBack={toAmount} />}
        footOn="sand"
        foot={
          <View style={styles.foot}>
            {error ? <Note tone="bad" testID="airtime-error">{error}</Note> : null}
            <Button label={!whole ? 'Type all eleven digits' : provider ? 'Go on' : 'Choose the network'} disabled={!whole || !provider} onPress={() => void toCheck()} testID="airtime-to-check" />
          </View>
        }
      >
        <Block on="sand">
          <View style={styles.top}>
            <Words as="heading" style={styles.grow}>Which phone?</Words>
          </View>
          <SavedRecipients
            choices={savedPhones.recipients.map((item) => ({ key: item.phoneNumber, label: nameOfNetwork(item.network), detail: item.phoneNumber }))}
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
          <Field
            label="Phone number, eleven digits"
            placeholder="0803 512 4471"
            value={localPhone(phone)}
            onChange={(t) => {
              const digits = t.replace(/[^\d]/g, '').slice(0, DIGITS);
              setPhone(digits);
              setError(null);
              if (digits.length === DIGITS) Keyboard.dismiss();
            }}
            input={{ keyboardType: 'number-pad', maxLength: 16 }}
            // Nobody remembers the number they are topping up. It is almost always somebody else's.
            after={<IconButton icon="person" label="Choose from your contacts" onPress={() => void chooseContact()} testID="airtime-contacts" />}
            style={styles.phone}
            testID="airtime-phone-input"
          />
          <Pill
            fill
            options={NETWORK_NAMES}
            value={NETWORK_NAMES.find((name) => name === network) ?? null}
            onChange={(name) => {
              setProvider(NETWORKS[NETWORK_NAMES.indexOf(name)]);
              setProviderTouched(true);
            }}
            label="Mobile network"
            testID="airtime-network"
          />
          <Words as="detail" muted style={styles.above}>
            {detected
              ? `By its first digits it is ${/^[AM]/.test(detected) ? 'an' : 'a'} ${nameOfNetwork(detected)} number.${provider && provider !== detected ? ` You chose ${network}.` : ''} Numbers move between networks, so change it if you know better.`
              : phoneDigits.length === DIGITS
                ? 'Veil does not know these first digits. If the number is right, choose its network.'
                : 'The network is found by the first digits.'}
          </Words>
          <Recent orders={recentOrders} asking={isRechecking} onAsk={() => void handleRecheckOrders()} onOpen={show} />
        </Block>
      </Screen>
    );
  }

  return (
    <Screen
      key="amount"
      testID="airtime-form"
      head={<Head title="Airtime" />}
      footOn="sand"
      keys={<Keypad value={amountNGN} onChange={setAmountNGN} decimals={0} />}
      foot={
        <View style={styles.foot}>
          {error ? <Note tone="bad" testID="airtime-error">{error}</Note> : null}
          <Button
            label={ngn <= 0 ? 'Type an amount' : tooMuch ? `Not enough ${code}` : 'Go on'}
            disabled={ngn <= 0 || rateState !== 'ready' || tooMuch}
            onPress={() => {
              setError(null);
              setStep('number');
            }}
            testID="airtime-continue-btn"
          />
        </View>
      }
    >
      <Block on="sand">
        {undecided ? (
          <Note testID="airtime-undecided" style={styles.undecided} below={<SmallButton outline label="See how it stands" onPress={() => show(undecided)} style={styles.start} testID="airtime-see" />}>
            {`${naira(undecided.amount)} for ${localPhone(undecided.identifier)}: ${shortly(undecided)}.`}
          </Note>
        ) : null}
        <View style={styles.top}>
          <Words as="heading" style={styles.grow}>Amount</Words>
          <Pill options={['USDC', 'XLM'] as const} value={code as 'USDC' | 'XLM'} onChange={(next) => setCoin(next.toLowerCase() as NairaCoin)} label="Pay with" testID="airtime-coin" />
        </View>
        <KeyedNaira value={amountNGN} testID="airtime-typed" />
        <Quick amounts={QUICK_AMOUNTS} onPick={(q) => setAmountNGN(String(q))} />
        <View style={styles.above}>
          {rateState === 'ready' && cost > 0 ? <Line name="You pay, about" value={feeWords(cost, code)} testID="airtime-costs" /> : null}
          {tooMuch ? <Note tone="bad" testID="airtime-too-much">That is more than this wallet holds.</Note> : null}
          {have === null ? null : <Line name="In this wallet" value={`${coins(have, 'usdc')} ${code}`} testID="airtime-has" />}
          <Rate state={rateState} words={rate ? `${naira(rate)} for 1 ${code}` : ''} again={() => void loadRate()} />
        </View>
        {feeFree ? (
          <Words as="detail" muted testID="airtime-fee-free" style={styles.above}>
            {AIRTIME_FEE_FREE_LINE}
          </Words>
        ) : null}
      </Block>
    </Screen>
  );
}

/** What was bought before, and how it stands. One that is still under way can be asked for again. */
function Recent({ orders, asking, onAsk, onOpen }: { orders: PersistedBillOrder[]; asking: boolean; onAsk: () => void; onOpen: (order: PersistedBillOrder) => void }) {
  const mine = orders.filter((order) => order.category === 'airtime').slice(0, 5);
  if (!mine.length) return null;
  const open = mine.some((order) => plainOrderStatus(order.status, 'bill').tone === 'pending');
  return (
    <View style={styles.recent} testID="airtime-recent">
      <View style={styles.across}>
        <Words as="heading" style={styles.grow}>Bought before</Words>
        {open ? <SmallButton outline label={asking ? 'Asking' : 'Ask again'} busy={asking} onPress={onAsk} testID="airtime-recheck" /> : null}
      </View>
      {mine.map((order, i) => (
        <Row key={order.orderId} first={!i} name={`${nameOfNetwork(order.provider)} ${localPhone(order.identifier)}`} onPress={order.txHash && isBillOrderAsked(order) ? () => onOpen(order) : undefined} detail={`${plainOrderStatus(order.status, 'bill').label}, ${when(order.time)}`} sum={naira(order.amount)} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  foot: { gap: 12 },
  phone: { marginTop: 14, marginBottom: 12 },
  above: { marginTop: 8 },
  lines: { marginTop: 8 },
  // The same on every step, so that the figure under it does not move.
  top: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
  ended: { fontSize: 28, lineHeight: 34 },
  undecided: { marginBottom: 8 },
  start: { alignSelf: 'flex-start', marginTop: 4 },
  across: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, marginTop: 4 },
  grow: { flex: 1 },
  recent: { marginTop: 20 },
});
