import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';

import { FlowHeader } from '../components/FlowHeader';
import { useTheme } from '../hooks/useTheme';
import { useNetwork } from '../hooks/useNetwork';
import type { ThemeColors } from '../lib/theme';
import { fontFamily } from '../theme/typography';
import {
  NIGERIAN_BANKS,
  POPULAR_BANKS,
  bankName,
  bankSlug,
  highlight,
} from '../lib/nigerianBanks';
import {
  OfframpTimeout,
  OfframpUnavailable,
  createOrder,
  getOfframpRate,
  type OfframpCoin,
  getOrderStatus,
  isFailure,
  OfframpOrderUnreadable,
  activeOrder,
  forgetActiveOrder,
  isTerminal,
  rememberActiveOrder,
  rememberDepositAddress,
  verifyBankAccount,
  type OfframpOrder,
  type VerifiedBank,
} from '../lib/offramp';
import { getFeePayerAddress } from '../lib/activity';
import { getWalletAddress } from '../lib/walletStore';
import { loadHoldings, type Holding } from '../lib/holdings';
import { errorMessage } from '../lib/errorMessage';
import {
  CASH_OUT_POLL_ERROR_NOTICE_AFTER,
  isOrderExpired,
  orderSecondsLeft,
  payDisabledReason,
} from '../lib/cashOutOrderState';
import { NotEnoughToSend, previewSpendFee, spendAsset } from '../lib/spendAsset';
import { consumeCashOutHandoff } from '../lib/cashOutHandoff';
import { saveNairaOrder } from '../lib/nairaOrders';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import type { PlatformFee } from '../lib/platformFee';
import { useWallet } from '../components/WalletProvider';
import { BankMark } from '../components/BankMark';
import { SavedRecipients, SaveRecipientSwitch } from '../components/SavedRecipients';
import { useSavedRecipients } from '../hooks/useSavedRecipients';
import { CloseIcon, SearchIcon } from '../components/icons';

/** Circle's USDC on mainnet — the only asset Linq's Stellar leg credits. */
const USDC_MAINNET_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

/**
 * Cash out — USDC to a Nigerian bank account.
 *
 * Four steps, in the order that fails cheapest first: amount, then the bank
 * account (verified against the bank's own records before anything is
 * created), then a review, then the deposit and its status.
 *
 * The bank check is deliberately before order creation. A wrong account name
 * is a failed payout that surfaces minutes later in a webhook, after the USDC
 * has already left — while a name mismatch caught here is just a typo the user
 * fixes on screen.
 */

type Step = 'amount' | 'bank' | 'review' | 'deposit' | 'done';

const POLL_MS = 6_000;

/**
 * Linq's status strings in the user's terms.
 *
 * Theirs describe their own internals — "processing: wallet worker on it.."
 * sounds like work is happening TO the order when it means they are waiting
 * for a deposit that only the user can make. Left as-is, the screen tells
 * someone to stand by at the exact moment they need to act.
 */
function describeStatus(status: string): string {
  const s = status.toLowerCase();
  if (s.includes('wallet worker') || s === 'initiated') {
    return 'Waiting for your USDC to arrive';
  }
  if (s.includes('bank queue')) return 'Deposit received — sending to the bank';
  if (s.includes('disbursed')) return 'Naira sent to the bank account';
  if (s.includes('settled')) return 'Complete';
  // Before `failed`: the backend sends a refund as "refunded (failed)" so older
  // builds can finish the order, and a refund is not the same as a failed payout.
  if (s.includes('refund')) return 'Refunded — the USDC was sent back to your spending account';
  if (s.includes('timeout') || s.includes('expire')) return 'Expired — no deposit arrived in time';
  if (s.includes('cancel') || s.includes('revers')) return 'Cancelled — any USDC that arrived is returned';
  if (s.includes('failed')) return 'The bank payout failed';
  return status;
}

/**
 * The asset this screen cashes out.
 *
 * Named because every figure on it is naira per one unit of it: `ngn / rate`
 * is only the right amount of asset if `rate` was asked for this asset, which
 * the backend now requires rather than guesses. A second asset here turns this
 * into per-selection state - it must not stay a constant while two are offered.
 */
const CASH_OUT_COIN: OfframpCoin = 'usdc';

export default function CashOutScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  // Linq's Stellar leg is mainnet only. Their deposit wallets are mainnet
  // accounts and the asset they credit is Circle's mainnet USDC
  // (GA5ZSEJY...), so a testnet wallet has nothing that can reach them: the
  // refund address does not exist on the chain they check, and testnet USDC
  // cannot be sent to a mainnet account at all. There is no sandbox.
  const { networkName } = useNetwork();
  const mainnetOnly = networkName !== 'mainnet';

  const [step, setStep] = useState<Step>('amount');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 'loading' and 'failed' are separate states. Collapsing both into a null
  // rate meant a failed fetch showed "Fetching the current rate..." forever,
  // with no error and nothing to retry — the screen looked busy rather than
  // broken.
  // Arriving from the agent, the amount and rate are already settled; the
  // screen opens on them rather than refetching and briefly disagreeing.
  const [handoff] = useState(consumeCashOutHandoff);
  const [rate, setRate] = useState<number | null>(handoff?.rate ?? null);
  const [rateState, setRateState] = useState<'loading' | 'ready' | 'failed'>(
    handoff ? 'ready' : 'loading',
  );
  const [amountNGN, setAmountNGN] = useState(handoff ? String(handoff.amountNGN) : '');

  // What the wallet can actually cash out. Read through loadHoldings so it is
  // the COMBINED figure: a smart wallet holds USDC in two places — the
  // fee-payer's trustline and the contract's own SAC balance — and showing
  // either one alone understates what is spendable.
  const [usdcBalance, setUsdcBalance] = useState<number | null>(null);

  const [bankCode, setBankCode] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [verified, setVerified] = useState<VerifiedBank | null>(null);
  const [saveForNextTime, setSaveForNextTime] = useState(false);
  const savedBanks = useSavedRecipients('bank');
  // Bumped when a saved account is tapped, so tapping the one already in the
  // form asks the bank again instead of leaving Continue disabled.
  const [lookup, setLookup] = useState(0);

  const [order, setOrder] = useState<OfframpOrder | null>(null);
  // Linq expires an order 10 minutes after creation if no deposit arrives.
  // Without a visible clock the screen reads as "working on it" when in fact
  // it is waiting for the user, and the window closes silently.
  const [createdAt, setCreatedAt] = useState<number | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [status, setStatus] = useState<string>('initiated');
  const [copied, setCopied] = useState(false);
  const [bankQuery, setBankQuery] = useState('');
  const [payHash, setPayHash] = useState<string | null>(null);
  /** Whether a status read has succeeded for the current order. */
  const [statusReadSucceeded, setStatusReadSucceeded] = useState(false);
  /** True after several poll failures in a row; never means the order failed. */
  const [statusRefreshFailed, setStatusRefreshFailed] = useState(false);
  /**
   * What the wallet can actually send when it holds slightly less than the
   * order. The provider's rate rounds the order up (5.4 USDC against 5.3937967
   * held), and the payout follows what arrives, so sending everything is a
   * working order rather than a failure.
   */
  const [sendableInstead, setSendableInstead] = useState<number | null>(null);
  const { wallet } = useWallet();

  /**
   * Pay the deposit without leaving the screen.
   *
   * Handing this to /send meant the order fell out of view at the exact moment
   * it mattered, and the passkey — the thing that makes this wallet what it is
   * — appeared on a different screen with none of the order's context. The
   * routing is shared with the send screen rather than copied, so both spend
   * from the same source for the same balance.
   */
  const payFromWallet = async (amountOverride?: number) => {
    if (!order) return;
    setError(null);
    setSendableInstead(null);
    setBusy(true);
    try {
      const hash = await spendAsset({
        to: order.walletAddress,
        amount: String(amountOverride ?? order.amountStableCoin),
        asset: { code: 'USDC', issuer: USDC_MAINNET_ISSUER },
        deploy: wallet.deploy,
      });
      setPayHash(hash);
      // Save the paid state beside the order so leaving the screen, or closing
      // the app, cannot offer Pay for the same deposit a second time.
      await rememberActiveOrder(order.id, order.accessToken, hash);
      void saveNairaOrder({
        kind: 'cashout',
        orderId: order.id,
        amountNGN: order.amountNGN,
        amountCrypto: order.amountStableCoin,
        asset: (order.coin || 'usdc').toLowerCase(),
        status,
        txHash: hash,
        readToken: order.accessToken,
      });
    } catch (err) {
      if (isPasskeyCancellation(err)) {
        // Dismissing the passkey leaves the order where it was, unpaid and
        // unmarked. Nothing on chain moved, so there is nothing to report.
        setError(null);
        setSendableInstead(null);
        return;
      }
      if (err instanceof NotEnoughToSend && err.available > 0 && err.available >= err.requested * 0.9) {
        // Floor to the stroop, so the offer never exceeds what is there.
        setSendableInstead(Math.floor(err.available * 1e7) / 1e7);
        setError(
          `Your wallet holds ${err.available.toLocaleString('en-US', { maximumFractionDigits: 7 })} USDC, a little less than this order. You can send all of it: the payout follows what arrives.`,
        );
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  /**
   * Walk away from an order that has not been paid.
   *
   * The provider has no cancel call, and does not need one: an order nobody
   * pays expires on its own after 10 minutes, and no money has moved. What
   * kept users stuck was the app remembering the order and reopening it. A new
   * idempotency key is minted so the next order is a new one, not a replay.
   */
  const cancelOrder = () => {
    void forgetActiveOrder();
    setOrder(null);
    setStatus('initiated');
    setPayHash(null);
    setSendableInstead(null);
    setCreatedAt(null);
    setSecondsLeft(null);
    setStatusReadSucceeded(false);
    setStatusRefreshFailed(false);
    setError(null);
    idempotencyKey.current = `veil_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    setStep('amount');
  };


  // The idempotency key is generated ONCE per attempt and reused on retry.
  // A fresh key on a retry is how one order becomes two, and the second one
  // also gets paid for.
  const idempotencyKey = useRef<string>(
    `veil_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
  );

  const loadRate = useCallback(() => {
    setRateState('loading');
    getOfframpRate(CASH_OUT_COIN)
      .then((r) => {
        setRate(r.rate);
        setRateState('ready');
      })
      .catch((err) => {
        // The screen says one thing for every cause, which is right for the
        // user and useless for us: a preview build with no backend URL
        // configured threw "No backend configured" instantly and read on
        // screen as the rate service being unreachable.
        console.warn('[cash-out] rate fetch failed:', errorMessage(err));
        setRateState('failed');
      });
  }, []);

  useEffect(() => {
    loadRate();
  }, [loadRate]);

  // Resume an order left in flight.
  //
  // Sending the deposit means leaving this screen, and coming back used to
  // land on a blank amount form with the order gone — after real money had
  // been sent. The id is all that needs remembering; the backend holds the
  // rest, so the status below is authoritative rather than a local guess.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const saved = await activeOrder();
      if (!saved || !alive) return;
      // Restore the saved deposit hash even before the status read returns, so
      // a paid order never offers Pay again on return.
      if (saved.payHash) setPayHash(saved.payHash);
      try {
        const live = await getOrderStatus(saved.id, saved.token);
        if (!alive) return;
        setStatusReadSucceeded(true);
        setStatus(live.status);
        void saveNairaOrder({
          kind: 'cashout',
          orderId: live.id,
          amountNGN: live.amountNGN,
          amountCrypto: live.amountStableCoin,
          asset: 'usdc',
          status: live.status,
          // Omitted once the order has ended, so the stored token is dropped.
          readToken: isTerminal(live.status) ? undefined : saved.token,
        });
        if (isTerminal(live.status)) {
          setStep('done');
          void forgetActiveOrder();
          return;
        }
        setOrder({
          id: live.id,
          walletAddress: live.depositAddress ?? '',
          coinType: '',
          chain: 'stellar',
          coin: 'usdc',
          amountStableCoin: live.amountStableCoin,
          amountNGN: live.amountNGN,
          rate: live.rate ?? 0,
          status: live.status,
          // The status read does not return the token; it came from storage and
          // the poll below needs it again.
          accessToken: saved.token,
        });
        // Both come from the backend now. Without them a resumed order showed
        // "₦0 / USDC" and a countdown with no start — a dash where the minutes
        // belong, which reads as an order that has expired when it has not.
        if (live.createdAt) setCreatedAt(new Date(live.createdAt).getTime());
        setStep('deposit');
      } catch (err) {
        if (err instanceof OfframpOrderUnreadable) {
          // The pointer is no good — an order created before this app build
          // kept the token, or one whose token was superseded by a retry. It
          // will still settle; we just cannot follow it here, and keeping the
          // pointer would mean failing this read on every single launch.
          void forgetActiveOrder();
          if (alive) {
            setError(
              'A cash-out from an earlier version of the app can no longer be tracked here. ' +
                'It still completes — check Activity, or your bank alerts.',
            );
          }
          return;
        }
        // Unreachable backend: leave the fresh form rather than showing an
        // order we cannot describe.
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const address = await getWalletAddress();
        if (!address) return;
        const holdings = await loadHoldings(address);
        const usdc = holdings.find((h: Holding) => h.code.toUpperCase() === 'USDC');
        if (alive) setUsdcBalance(usdc ? Number(usdc.balance) : 0);
      } catch {
        if (alive) setUsdcBalance(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const ngn = Number(amountNGN.replace(/,/g, ''));
  const estimatedUsdc = rate && ngn > 0 ? ngn / rate : null;

  // Disclosed on review, before the passkey. Decided by the same function
  // `spendAsset` uses, so what is shown is what is taken. Null means nothing
  // will be charged — the usual case, since paying from the Veil smart wallet
  // is free and only the spending account carries a fee.
  const [veilFee, setVeilFee] = useState<PlatformFee | null>(null);
  useEffect(() => {
    if (step !== 'review' || !estimatedUsdc) return;
    let cancelled = false;
    void (async () => {
      const fee = await previewSpendFee({
        amount: String(estimatedUsdc),
        asset: { code: 'USDC', issuer: USDC_MAINNET_ISSUER },
      }).catch(() => null);
      if (!cancelled) setVeilFee(fee);
    })();
    return () => {
      cancelled = true;
    };
  }, [step, estimatedUsdc]);
  // The most naira this balance can produce, floored to whole naira so the
  // suggestion never asks for more USDC than the wallet holds.
  const maxNGN = rate && usdcBalance ? Math.floor(usdcBalance * rate) : null;
  const overBalance = maxNGN !== null && ngn > maxNGN;

  // Verification is a lookup, not a decision. It needs a bank and ten digits
  // and nothing else, so it runs the moment it has both — a button whose only
  // job was to say "now" is a step the user has to discover. The ref stops a
  // failed lookup from retrying itself forever on the same pair.
  const attempted = useRef<string | null>(null);

  useEffect(() => {
    if (step !== 'bank') return;
    const account = accountNumber.trim();
    if (!bankCode || account.length !== 10) return;
    const key = `${bankCode}:${account}`;
    if (attempted.current === key) return;
    attempted.current = key;

    let cancelled = false;
    setError(null);
    setBusy(true);
    verifyBankAccount(bankCode, account)
      .then((v) => {
        if (!cancelled) setVerified(v);
      })
      .catch((err) => {
        if (cancelled) return;
        setVerified(null);
        setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });

    return () => {
      cancelled = true;
    };
  }, [step, bankCode, accountNumber, lookup]);

  /** Any edit to the pair invalidates the name the bank gave us for it. */
  const clearVerification = () => {
    setVerified(null);
    setError(null);
    attempted.current = null;
  };

  const handleCreateOrder = async () => {
    setError(null);
    setBusy(true);
    try {
      const wallet = await getWalletAddress();
      // The refund address must be the CLASSIC account. A Veil wallet is a
      // contract, which cannot hold a trustline and which Linq rejects — a
      // refund sent there could never settle.
      const feePayer = await getFeePayerAddress();
      if (!wallet || !feePayer) {
        throw new Error('This device has no wallet to cash out from.');
      }
      if (!verified) throw new Error('Verify the bank account first.');

      const created = await createOrder({
        amountNGN: ngn,
        bankAccount: verified.accountNumber,
        bankCode: verified.bankCode,
        bankName: verified.bankName || bankName(verified.bankCode),
        accountName: verified.accountName,
        refundAddress: feePayer,
        walletAddress: wallet,
        idempotencyKey: idempotencyKey.current,
      });
      if (saveForNextTime) {
        void savedBanks.save({
          kind: 'bank',
          bankCode: verified.bankCode,
          bankName: verified.bankName || bankName(verified.bankCode),
          accountNumber: verified.accountNumber,
          accountName: verified.accountName,
        }).catch(() => undefined);
        setSaveForNextTime(false);
      }
      setOrder(created);
      setStatus(created.status);
      setCreatedAt(Date.now());
      setPayHash(null);
      setSendableInstead(null);
      setStatusReadSucceeded(true);
      setStatusRefreshFailed(false);
      void saveNairaOrder({
        kind: 'cashout',
        orderId: created.id,
        amountNGN: created.amountNGN,
        amountCrypto: created.amountStableCoin,
        asset: (created.coin || 'usdc').toLowerCase(),
        status: created.status,
        bankName: verified.bankName || bankName(verified.bankCode),
        readToken: created.accessToken,
      });
      void rememberActiveOrder(created.id, created.accessToken);
      // So the activity feed can call this "Cashed out" rather than a transfer
      // to an unknown address.
      void rememberDepositAddress(created.walletAddress);
      setStep('deposit');
    } catch (err) {
      setError(
        err instanceof OfframpUnavailable
          ? 'Cash out is unavailable right now. Try again shortly.'
          : err instanceof OfframpTimeout
            ? // Both the request and its automatic repeat ran out of time, so we
              // genuinely do not know whether the order exists. Say that, rather
              // than inviting a tap that might create a second one.
              "This is taking longer than usual. Your cash-out may still have been created " +
              '\u2014 check Activity before starting another one.'
            : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  };

  // Poll while the order is in flight. The webhook is a push the backend might
  // have missed — a sleeping instance, a failed delivery — so the screen asks
  // rather than waits to be told.
  const activeOrderId = order?.id;
  const activeOrderToken = order?.accessToken;
  useEffect(() => {
    if (step !== 'deposit' || !activeOrderId) return;
    let alive = true;
    let consecutiveErrors = 0;
    let timer: ReturnType<typeof setInterval> | undefined;
    const tick = async () => {
      try {
        const s = await getOrderStatus(activeOrderId, activeOrderToken);
        if (!alive) return;
        consecutiveErrors = 0;
        setStatusReadSucceeded(true);
        setStatusRefreshFailed(false);
        setStatus(s.status);
        // The settled figures replace the quote as soon as the provider has
        // them: a payout follows what arrived, at the rate when it settled, so
        // the two differ by a few naira either way. The receipt has to be the
        // payout — a store handed a receipt that disagrees with its own credit
        // alert has every reason to doubt it.
        setOrder((prev) =>
          prev ? { ...prev, amountStableCoin: s.amountStableCoin, amountNGN: s.amountNGN } : prev,
        );
        void saveNairaOrder({
          kind: 'cashout',
          orderId: activeOrderId,
          amountNGN: s.amountNGN,
          amountCrypto: s.amountStableCoin,
          asset: 'usdc',
          status: s.status,
        });
        if (isTerminal(s.status)) {
          setStep('done');
          void forgetActiveOrder();
        }
      } catch (err) {
        if (err instanceof OfframpOrderUnreadable) {
          // Not transient: retrying cannot produce a credential we do not have.
          // Stopping the interval matters more than the message — otherwise this
          // polls a guaranteed failure every few seconds for as long as the
          // screen is open. The last status we did read stays on screen; it is
          // still the truth, just no longer being refreshed.
          if (timer) clearInterval(timer);
          if (alive) {
            setError(
              'We can no longer check this cash-out from this device. It still completes — ' +
                'your bank alert is the receipt.',
            );
          }
          return;
        }
        // Transient: the next tick tries again. After a few failures in a row,
        // say the status cannot be refreshed without calling the order failed.
        consecutiveErrors += 1;
        if (alive && consecutiveErrors >= CASH_OUT_POLL_ERROR_NOTICE_AFTER) {
          setStatusRefreshFailed(true);
        }
      }
    };
    void tick();
    timer = setInterval(tick, POLL_MS);
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
  }, [step, activeOrderId, activeOrderToken]);

  useEffect(() => {
    if (step !== 'deposit' || createdAt === null) return;
    const tick = () => setSecondsLeft(orderSecondsLeft(createdAt));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [step, createdAt]);

  const copyDeposit = async () => {
    if (!order) return;
    await Clipboard.setStringAsync(order.walletAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };


  const stepNumber = step === 'amount' ? 1 : step === 'bank' ? 2 : 3;
  // Searching, as a state rather than a side effect of a non-empty box: it is
  // what swaps the POPULAR chips for the results panel.
  const query = bankQuery.trim().toLowerCase();
  const searching = query !== '';

  // A deposit sent from another wallet, or by an older app version, has no hash
  // here, but the provider's status shows that it arrived.
  const paidRef =
    payHash ?? (/bank queue|disbursed|settled/i.test(status) ? 'deposit-seen' : null);
  const expired = isOrderExpired(secondsLeft, paidRef);
  const payDisabled = payDisabledReason({
    busy,
    payHash: paidRef,
    secondsLeft,
    statusReadSucceeded,
  });
  const statusText = expired
    ? 'Expired — no deposit arrived in time'
    : payHash !== null &&
        (status === 'initiated' ||
          status.toLowerCase().includes('wallet worker') ||
          isFailure(status))
      ? 'USDC sent — processing your payout'
      : describeStatus(status);
  // Matched on the short name too, so typing "kuda" finds "Kuda Microfinance
  // Bank" and "gt" finds GTBank.
  const filteredBanks = searching
    ? NIGERIAN_BANKS.filter(
        (b) =>
          b.name.toLowerCase().includes(query) ||
          (b.short ?? '').toLowerCase().includes(query),
      )
    : [];

  return (
    <SafeAreaView style={styles.screen} edges={['top']}>
      <View style={styles.header}>
        <FlowHeader title="Cash out" />
        {/* A three-step line under the title. The flow leaves the screen to
            send, so knowing where you are in it — and that there is an end —
            is worth the two lines it costs. */}
        {!mainnetOnly && step !== 'deposit' && step !== 'done' ? (
          <View style={styles.progressRow}>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { flex: stepNumber }]} />
              <View style={{ flex: 3 - stepNumber }} />
            </View>
            <Text style={styles.progressLabel}>{stepNumber} / 3</Text>
          </View>
        ) : null}
      </View>

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={16}
      >
        <ScrollView
          style={styles.flex}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
        >
        {mainnetOnly ? (
          <View style={styles.hairlineCard}>
            <Text style={styles.eyebrow}>MAINNET ONLY</Text>
            <Text style={styles.question}>Switch to mainnet to cash out</Text>
            <Text style={styles.hint}>
              Payouts settle in real naira against real USDC, so this only works on
              mainnet — there is no test mode. Switch network in Settings, then come back.
            </Text>
          </View>
        ) : null}

        {!mainnetOnly && step === 'amount' && (
          <>
            <View style={styles.hairlineCard}>
              <Text style={styles.eyebrow}>AVAILABLE TO CASH OUT</Text>
              <Text style={styles.money}>
                {usdcBalance === null ? '—' : `${usdcBalance.toFixed(2)} USDC`}
              </Text>
              {maxNGN !== null ? (
                <Text style={styles.hint}>up to ₦{maxNGN.toLocaleString('en-US')}</Text>
              ) : null}
            </View>

            <Text style={styles.question}>How much do you want to receive?</Text>

            <View style={styles.amountRow}>
              <Text style={styles.currency}>₦</Text>
              <TextInput
                style={styles.amountValue}
                value={amountNGN}
                onChangeText={(t) => setAmountNGN(t.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1'))}
                keyboardType="decimal-pad"
                placeholder="0"
                placeholderTextColor={colors.textFaint}
                numberOfLines={1}
                accessibilityLabel="Amount in naira"
              />
            </View>

            <View style={styles.underAmount}>
              <Text style={styles.hint}>
                {estimatedUsdc !== null ? `≈ ${estimatedUsdc.toFixed(2)} USDC` : ' '}
              </Text>
              {maxNGN !== null && maxNGN > 0 ? (
                <Pressable
                  onPress={() => setAmountNGN(String(maxNGN))}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.maxPill, pressed && styles.pressed]}
                >
                  <Text style={styles.maxPillText}>Max · ₦{maxNGN.toLocaleString('en-US')}</Text>
                </Pressable>
              ) : null}
            </View>

            {rateState === 'failed' ? (
              <Pressable onPress={loadRate} accessibilityRole="button">
                <Text style={styles.error}>
                  Couldn&apos;t reach the rate service. Tap to try again.
                </Text>
              </Pressable>
            ) : rateState === 'loading' ? (
              <Text style={styles.hint}>Fetching the current rate…</Text>
            ) : (
              <Text style={styles.hint}>
                Rate ₦{rate?.toLocaleString('en-US')} per USDC — indicative. The rate is
                fixed when the order is created.
              </Text>
            )}

            {overBalance ? (
              <Text style={styles.error}>
                That is more than this wallet holds. The most you can cash out is ₦
                {maxNGN?.toLocaleString('en-US')}.
              </Text>
            ) : null}


            <Pressable
              onPress={() => setStep('bank')}
              disabled={!(ngn > 0) || overBalance}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.primary,
                (!(ngn > 0) || overBalance) && styles.primaryDisabled,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.primaryText}>Continue</Text>
            </Pressable>
          </>
        )}

        {!mainnetOnly && step === 'bank' && (
          <>
            <Text style={styles.question}>Which account should we pay?</Text>
            <SavedRecipients
              choices={savedBanks.recipients.map((item) => ({
                key: `${item.bankCode}:${item.accountNumber}`,
                label: item.bankName,
                detail: item.accountNumber,
              }))}
              onPick={(key) => {
                const item = savedBanks.recipients.find(
                  (entry) => `${entry.bankCode}:${entry.accountNumber}` === key
                );
                if (!item) return;
                clearVerification();
                setBankCode(item.bankCode);
                setAccountNumber(item.accountNumber);
                setLookup((n) => n + 1);
              }}
              onRemove={(key) => {
                const item = savedBanks.recipients.find(
                  (entry) => `${entry.bankCode}:${entry.accountNumber}` === key
                );
                if (item) void savedBanks.remove(item).catch(() => undefined);
              }}
            />

            <View style={styles.field}>
              <View style={styles.fieldHead}>
                <Text style={styles.eyebrow}>ACCOUNT NUMBER</Text>
                <Text style={styles.counter}>{accountNumber.trim().length} / 10</Text>
              </View>
              <TextInput
                style={styles.fieldInput}
                value={accountNumber}
                onChangeText={(t) => {
                  setAccountNumber(t);
                  clearVerification();
                }}
                keyboardType="number-pad"
                maxLength={10}
                placeholder="0000000000"
                placeholderTextColor={colors.textFaint}
                accessibilityLabel="Account number"
              />
            </View>

            <View style={styles.field}>
              <Text style={styles.eyebrow}>BANK</Text>
              {bankCode ? (
                // Once a bank is chosen the other fourteen are noise — and
                // worse, leaving them on screen reads as "still choosing".
                // The answer stays visible; changing it is one tap away.
                <View style={styles.bankChosen}>
                  <View style={styles.bankChosenLeft}>
                    <BankMark
                      bank={{ name: bankName(bankCode), slug: bankSlug(bankCode) }}
                      size={28}
                    />
                    <Text style={styles.bankName}>{bankName(bankCode)}</Text>
                  </View>
                  <Pressable
                    onPress={() => {
                      setBankCode('');
                      setBankQuery('');
                      clearVerification();
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="Change bank"
                    style={({ pressed }) => [styles.changeHit, pressed && styles.pressed]}
                  >
                    <Text style={styles.changeLink}>Change</Text>
                  </Pressable>
                </View>
              ) : (
                <>
                  {/* Six chips, and a search box for the rest.
                      Almost everyone banks with one of the six, so the common
                      case is one tap and no typing. Listing all fifteen as rows
                      made the common case a scan, and listing nothing until you
                      type made it a guess. */}
                  <View style={styles.searchRow}>
                    <SearchIcon size={18} color={colors.textFaint} />
                    <TextInput
                      style={styles.searchInput}
                      value={bankQuery}
                      onChangeText={setBankQuery}
                      placeholder="Search banks"
                      placeholderTextColor={colors.textFaint}
                      accessibilityLabel="Search banks"
                      autoCorrect={false}
                      autoCapitalize="none"
                    />
                    {searching ? (
                      <Pressable
                        onPress={() => setBankQuery('')}
                        accessibilityRole="button"
                        accessibilityLabel="Clear search"
                        hitSlop={8}
                        style={({ pressed }) => [styles.clearBtn, pressed && styles.pressed]}
                      >
                        <CloseIcon size={11} color={colors.textSecondary} strokeWidth={2.4} />
                      </Pressable>
                    ) : null}
                  </View>

                  {searching ? (
                    /* The design floats this over the chips. Here it takes
                       their place instead — they are mutually exclusive, so
                       nothing is covered, and an absolutely-positioned panel
                       inside a ScrollView gets clipped on Android for no gain. */
                    <View style={styles.results}>
                      {filteredBanks.length > 0 ? (
                        filteredBanks.map((b) => (
                          <Pressable
                            key={b.code}
                            onPress={() => {
                              setBankCode(b.code);
                              setBankQuery('');
                            }}
                            accessibilityRole="button"
                            accessibilityLabel={b.name}
                            style={({ pressed }) => [styles.resultRow, pressed && styles.resultOn]}
                          >
                            <BankMark bank={b} size={32} />
                            <Text style={styles.resultName} numberOfLines={1}>
                              {highlight(b.name, query).map((part, i) => (
                                <Text key={i} style={part.hit ? styles.resultHit : undefined}>
                                  {part.text}
                                </Text>
                              ))}
                            </Text>
                          </Pressable>
                        ))
                      ) : (
                        <Text style={styles.noMatch}>
                          No bank matches “{bankQuery.trim()}”. Try the short name, like GTBank or
                          UBA.
                        </Text>
                      )}
                    </View>
                  ) : (
                    <>
                      <Text style={styles.popularEyebrow}>POPULAR</Text>
                      <View style={styles.chipGrid}>
                        {POPULAR_BANKS.map((b) => (
                          <Pressable
                            key={b.code}
                            onPress={() => setBankCode(b.code)}
                            accessibilityRole="button"
                            accessibilityLabel={b.name}
                            style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
                          >
                            <BankMark bank={b} size={22} />
                            <Text style={styles.chipLabel} numberOfLines={1}>
                              {b.short ?? b.name}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    </>
                  )}
                </>
              )}
            </View>

            {/* The bank's own answer, in teal. This is the one fact on the
                screen the user did not supply, and the only guard against
                paying a stranger — so it is confirmed here, not buried. */}
            {verified ? (
              <View style={styles.verifiedBox}>
                <Text style={styles.verifiedEyebrow}>ACCOUNT VERIFIED</Text>
                <Text style={styles.verifiedName}>{verified.accountName.toUpperCase()}</Text>
              </View>
            ) : busy ? (
              // The lookup is silent otherwise, and a silent pause after the
              // last digit is indistinguishable from nothing happening.
              <View style={styles.verifiedBox}>
                <Text style={styles.verifiedEyebrow}>CHECKING</Text>
                <Text style={styles.checkingName}>Asking the bank who owns this account…</Text>
              </View>
            ) : null}

            <Pressable
              onPress={() => setStep('review')}
              disabled={!verified}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.primary,
                !verified && styles.primaryDisabled,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.primaryText}>Continue</Text>
            </Pressable>
          </>
        )}

        {!mainnetOnly && step === 'review' && verified && (
          <>
            <View style={styles.hairlineCard}>
              <Text style={styles.eyebrow}>THEY RECEIVE</Text>
              <Text style={styles.moneyLarge}>₦{ngn.toLocaleString('en-US')}</Text>
              <Text style={styles.hint}>
                You send {estimatedUsdc !== null ? `≈ ${estimatedUsdc.toFixed(2)} USDC` : '—'}
              </Text>
            </View>

            <View style={styles.rows}>
              <Row label="To" value={verified.accountName} />
              <Row label="Bank" value={verified.bankName || bankName(verified.bankCode)} />
              <Row label="Account" value={verified.accountNumber} mono />
              <Row label="Rate" value={`₦${order?.rate?.toLocaleString('en-US') ?? rate?.toLocaleString('en-US')} / USDC`} />
              {/* True, and worth saying: the fee payer covers it, so the amount
                  the user sends is the amount that counts. */}
              <Row label="Network fee" value="Under 0.01 XLM" />
              {veilFee ? (
                <Row label="Veil fee" value={`${veilFee.amount} ${veilFee.assetCode}`} />
              ) : null}
            </View>

            <Text style={styles.hint}>
              The exact USDC amount is fixed when the order is created, and you have 10
              minutes to send it.
            </Text>

            <SaveRecipientSwitch value={saveForNextTime} onChange={setSaveForNextTime} />

            <Pressable
              onPress={handleCreateOrder}
              disabled={busy}
              accessibilityRole="button"
              style={({ pressed }) => [styles.primary, busy && styles.primaryDisabled, pressed && styles.pressed]}
            >
              {busy ? (
                <ActivityIndicator color={colors.onAccent} />
              ) : (
                <Text style={styles.primaryText}>Create order</Text>
              )}
            </Pressable>
          </>
        )}

        {!mainnetOnly && step === 'deposit' && order && (
          <>
            <Text style={styles.eyebrow}>SEND THIS USDC NOW</Text>

            <View style={styles.depositHead}>
              <View>
                <Text style={styles.moneyLarge}>{order.amountStableCoin}</Text>
                <Text style={styles.hint}>USDC</Text>
              </View>
              {/* A ring, not a line of text. The window is the one thing on
                  this screen that runs out, and it should look like it is. */}
              <View style={styles.ring}>
                <Text style={[styles.ringTime, (expired || (secondsLeft !== null && secondsLeft < 120)) && styles.ringUrgent]}>
                  {secondsLeft === null
                    ? '—'
                    : `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`}
                </Text>
                <Text style={styles.ringLabel}>{expired ? 'expired' : 'left'}</Text>
              </View>
            </View>

            <Text style={styles.hint}>The order expires if nothing arrives in time.</Text>

            <View style={styles.field}>
              <Text style={styles.eyebrow}>TO · ON STELLAR</Text>
              <View style={styles.addressChip}>
                <Text style={styles.address} numberOfLines={2}>
                  {order.walletAddress}
                </Text>
                <Pressable onPress={copyDeposit} accessibilityRole="button" hitSlop={8}>
                  <Text style={styles.copy}>{copied ? 'Copied' : 'Copy'}</Text>
                </Pressable>
              </View>
            </View>

            <View style={styles.rows}>
              <Row label="They receive" value={`≈ ₦${order.amountNGN.toLocaleString('en-US')}`} />
              <Row label="Rate" value={`₦${order.rate.toLocaleString('en-US')} / USDC`} />
              <Row label="Status" value={statusText} accent />
            </View>

            {statusRefreshFailed ? (
              <Text style={styles.hint}>
                We cannot refresh this order&apos;s status right now. We will keep trying.
              </Text>
            ) : null}

            {expired ? (
              <Text style={styles.error}>
                This order has expired. No deposit arrived in time.
              </Text>
            ) : null}

            <Text style={styles.hint}>
              Send less and the payout follows what actually arrives, proportionally.
            </Text>

            {/* Paying from the wallet is the path — the passkey is the whole
                point of this app. Sending from elsewhere stays available, but
                as the quiet alternative rather than the only option. */}
            <Pressable
              onPress={() => payFromWallet()}
              disabled={payDisabled !== null}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.primary,
                payDisabled !== null && styles.primaryDisabled,
                pressed && styles.pressed,
              ]}
            >
              {busy ? (
                <ActivityIndicator color={colors.onAccent} />
              ) : (
                <Text style={styles.primaryText}>
                  {payDisabled === 'paid'
                    ? 'Sent — processing your payout'
                    : payDisabled === 'expired'
                      ? 'Order expired'
                      : payDisabled === 'checking'
                        ? 'Checking order status…'
                        : `Pay ${order.amountStableCoin} USDC from this wallet`}
                </Text>
              )}
            </Pressable>

            {expired ? (
              <Pressable
                onPress={cancelOrder}
                disabled={busy}
                accessibilityRole="button"
                style={({ pressed }) => [styles.primary, busy && styles.primaryDisabled, pressed && styles.pressed]}
              >
                <Text style={styles.primaryText}>Start a new cash-out</Text>
              </Pressable>
            ) : null}

            {sendableInstead !== null && paidRef === null && !expired ? (
              <Pressable
                onPress={() => payFromWallet(sendableInstead)}
                disabled={busy}
                accessibilityRole="button"
                style={({ pressed }) => [styles.primary, busy && styles.primaryDisabled, pressed && styles.pressed]}
              >
                <Text style={styles.primaryText}>Send all {sendableInstead} USDC instead</Text>
              </Pressable>
            ) : null}

            {!expired ? (
              <Pressable onPress={copyDeposit} accessibilityRole="button" style={styles.secondary}>
                <Text style={styles.secondaryText}>I&apos;ll send it from elsewhere</Text>
              </Pressable>
            ) : null}

            {paidRef === null && !expired ? (
              <Pressable
                onPress={cancelOrder}
                disabled={busy}
                accessibilityRole="button"
                style={styles.secondary}
              >
                <Text style={styles.secondaryText}>Cancel order</Text>
              </Pressable>
            ) : null}
          </>
        )}

        {!mainnetOnly && step === 'done' && (
          <>
            <View style={styles.hairlineCard}>
              <Text style={styles.eyebrow}>
                {!isFailure(status)
                  ? 'PAID OUT'
                  : status.toLowerCase().includes('refund')
                    ? 'REFUNDED'
                    : payHash !== null
                      ? 'BEING CHECKED'
                      : 'NOT COMPLETED'}
              </Text>
              <Text style={[styles.moneyLarge, isFailure(status) ? styles.failed : styles.settled]}>
                {isFailure(status) ? '—' : `₦${(order?.amountNGN ?? 0).toLocaleString('en-US')}`}
              </Text>
              <Text style={styles.hint}>
                {payHash !== null && isFailure(status) && !status.toLowerCase().includes('refund')
                  ? 'Your deposit was sent. We are checking the payout — check Activity or your bank alerts.'
                  : describeStatus(status)}
              </Text>
            </View>

            {/* A bare figure is not a receipt. This is the last thing the user
                sees of a payment they cannot reverse, so it says who was paid,
                where, and what it cost — the details they would otherwise go
                looking for in a bank app to confirm it was the right account. */}
            <View style={styles.rows}>
              {verified ? (
                <>
                  <Row label="To" value={verified.accountName} />
                  <Row label="Bank" value={verified.bankName || bankName(verified.bankCode)} />
                  <Row label="Account" value={verified.accountNumber} mono />
                </>
              ) : null}
              {order ? (
                <>
                  <Row label="You sent" value={`${order.amountStableCoin} USDC`} />
                  <Row label="Rate" value={`₦${order.rate.toLocaleString('en-US')} / USDC`} />
                </>
              ) : null}
              <Row label="Network fee" value="Under 0.01 XLM" />
            </View>

            {isFailure(status) ? (
              <Text style={styles.hint}>
                Any USDC that arrived is refunded to your classic address.
              </Text>
            ) : null}

            <Pressable
              onPress={() => router.back()}
              accessibilityRole="button"
              style={({ pressed }) => [styles.primary, pressed && styles.pressed]}
            >
              <Text style={styles.primaryText}>Done</Text>
            </Pressable>
          </>
        )}

        {error ? <Text style={styles.error}>{error}</Text> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Row({
  label,
  value,
  mono,
  accent,
}: {
  label: string;
  value: string;
  mono?: boolean;
  accent?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text
        style={[styles.rowValue, mono && styles.rowValueMono, accent && styles.rowValueAccent]}
        numberOfLines={1}
      >
        {value}
      </Text>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.background },
    flex: { flex: 1 },
    header: { paddingHorizontal: 20, paddingTop: 16, gap: 12 },
    body: { padding: 20, paddingBottom: 60, gap: 18 },

    progressRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    progressTrack: {
      flex: 1,
      height: 2,
      flexDirection: 'row',
      backgroundColor: colors.border,
      borderRadius: 2,
      overflow: 'hidden',
    },
    progressFill: { backgroundColor: colors.accent },
    progressLabel: {
      color: colors.textFaint,
      fontFamily: fontFamily.address,
      fontSize: 12,
    },

    // Hairlines, not grey blocks. A filled card on a light ground reads as a
    // second surface competing with the page; a rule says "these belong
    // together" and costs nothing.
    hairlineCard: {
      borderTopWidth: 1,
      borderBottomWidth: 1,
      borderColor: colors.border,
      paddingVertical: 16,
      gap: 6,
    },

    eyebrow: {
      color: colors.textFaint,
      fontFamily: fontFamily.accent,
      fontSize: 11,
      letterSpacing: 1.4,
      textTransform: 'uppercase',
    },
    eyebrowSub: {
      color: colors.textFaint,
      fontFamily: fontFamily.accent,
      fontSize: 10,
      letterSpacing: 1.2,
      marginTop: 12,
      marginBottom: 2,
    },
    question: { color: colors.textStrong, fontFamily: fontFamily.bodySemiBold, fontSize: 17 },
    hint: { color: colors.textMuted, fontFamily: fontFamily.body, fontSize: 13, lineHeight: 19 },
    error: { color: colors.danger, fontFamily: fontFamily.body, fontSize: 13, lineHeight: 19 },

    // Lora carries the money — it is the one thing on every screen the user is
    // actually deciding about.
    money: { color: colors.textStrong, fontFamily: fontFamily.heading, fontSize: 26 },
    moneyLarge: { color: colors.textStrong, fontFamily: fontFamily.heading, fontSize: 40 },
    settled: { color: colors.positive },
    failed: { color: colors.danger },

    amountRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
    currency: { color: colors.textFaint, fontFamily: fontFamily.heading, fontSize: 30 },
    amountValue: { flex: 1, color: colors.textStrong, fontFamily: fontFamily.heading, fontSize: 44 },
    underAmount: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },

    maxPill: {
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.border,
    },
    maxPillText: { color: colors.accentText, fontFamily: fontFamily.bodySemiBold, fontSize: 12 },

    field: { gap: 8 },
    fieldHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    counter: { color: colors.textFaint, fontFamily: fontFamily.address, fontSize: 12 },
    fieldInput: {
      color: colors.textPrimary,
      fontFamily: fontFamily.address,
      fontSize: 16,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      paddingVertical: 10,
    },

    searchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingTop: 10,
      paddingBottom: 12,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    searchInput: {
      flex: 1,
      minWidth: 0,
      padding: 0,
      color: colors.textStrong,
      fontFamily: fontFamily.body,
      fontSize: 15,
    },
    clearBtn: {
      width: 22,
      height: 22,
      borderRadius: 11,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surfaceMd,
    },

    // The raised panel from the design, in the chips' place.
    results: {
      marginTop: 8,
      backgroundColor: colors.surfaceRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      borderRadius: 16,
      padding: 6,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 18 },
      shadowOpacity: 0.14,
      shadowRadius: 40,
      elevation: 6,
    },
    resultRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      padding: 10,
      borderRadius: 12,
    },
    resultOn: { backgroundColor: colors.surfaceMd },
    resultName: {
      flex: 1,
      minWidth: 0,
      color: colors.textMuted,
      fontFamily: fontFamily.body,
      fontSize: 14,
    },
    // What you typed, inside the name you were looking for.
    resultHit: { color: colors.textStrong, fontFamily: fontFamily.bodySemiBold },
    noMatch: {
      paddingVertical: 14,
      paddingHorizontal: 10,
      color: colors.textMuted,
      fontFamily: fontFamily.body,
      fontSize: 13,
      lineHeight: 20,
    },

    popularEyebrow: {
      marginTop: 22,
      color: colors.textFaint,
      fontFamily: fontFamily.address,
      fontSize: 12,
      letterSpacing: 1,
    },
    chipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
    chip: {
      // Three to a row, as the design's grid does, minus the two gaps.
      width: '31.5%',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingLeft: 5,
      paddingRight: 10,
      paddingVertical: 5,
      borderRadius: 100,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    chipLabel: {
      flexShrink: 1,
      minWidth: 0,
      color: colors.textPrimary,
      fontFamily: fontFamily.body,
      fontSize: 12,
    },

    bankRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 13,
    },
    bankRowDivider: { borderTopWidth: 1, borderTopColor: colors.border },
    bankName: { color: colors.textPrimary, fontFamily: fontFamily.body, fontSize: 15 },
    bankChosen: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 14,
    },
    bankChosenLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 },
    changeHit: { paddingVertical: 4, paddingHorizontal: 6, marginRight: -6 },
    changeLink: {
      color: colors.accentText,
      fontFamily: fontFamily.bodySemiBold,
      fontSize: 13,
    },
    checkingName: {
      color: colors.textMuted,
      fontFamily: fontFamily.body,
      fontSize: 14,
      marginTop: 2,
    },

    // Teal, because this is a confirmation from outside the app — the bank's
    // own answer — and it should not look like the gold the user has been
    // tapping.
    verifiedBox: {
      backgroundColor: colors.positiveSurface,
      borderRadius: 14,
      paddingHorizontal: 16,
      paddingVertical: 14,
      gap: 4,
    },
    verifiedEyebrow: {
      color: colors.positive,
      fontFamily: fontFamily.accent,
      fontSize: 10,
      letterSpacing: 1.2,
    },
    verifiedName: { color: colors.positive, fontFamily: fontFamily.bodySemiBold, fontSize: 16 },

    rows: { borderTopWidth: 1, borderColor: colors.border },
    row: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 13,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    rowLabel: { color: colors.textMuted, fontFamily: fontFamily.body, fontSize: 13 },
    rowValue: { color: colors.textPrimary, fontFamily: fontFamily.bodyMedium, fontSize: 14, flexShrink: 1 },
    rowValueMono: { fontFamily: fontFamily.address },
    rowValueAccent: { color: colors.accentText },

    depositHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
    ring: {
      width: 84,
      height: 84,
      borderRadius: 42,
      borderWidth: 2,
      borderColor: colors.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    ringTime: { color: colors.textStrong, fontFamily: fontFamily.address, fontSize: 18 },
    ringUrgent: { color: colors.danger },
    ringLabel: { color: colors.textFaint, fontFamily: fontFamily.body, fontSize: 11 },

    addressChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 14,
      paddingHorizontal: 14,
      paddingVertical: 12,
    },
    address: { flex: 1, color: colors.textPrimary, fontFamily: fontFamily.address, fontSize: 12, lineHeight: 18 },
    copy: { color: colors.accentText, fontFamily: fontFamily.bodySemiBold, fontSize: 13 },

    primary: {
      backgroundColor: colors.accent,
      borderRadius: 999,
      paddingVertical: 16,
      paddingHorizontal: 20,
      alignItems: 'center',
      marginTop: 4,
    },
    primaryDisabled: { opacity: 0.35 },
    primaryText: { color: colors.onAccent, fontFamily: fontFamily.bodySemiBold, fontSize: 16 },

    secondary: { paddingVertical: 12, alignItems: 'center' },
    secondaryText: { color: colors.textMuted, fontFamily: fontFamily.bodyMedium, fontSize: 14 },

    pressed: { opacity: 0.6 },
  });
