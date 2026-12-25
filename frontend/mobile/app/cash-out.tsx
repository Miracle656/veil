import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { BankMark } from '../components/BankMark';
import { Address, Block, Button, Field, Figure, Hairline, Head, Icon, Line, Note, Row, Screen, Sheet, SmallButton, TextLink, useMeasures, Words } from '../components/kit';
import { clock, coins, copy, naira, Rate, RealMoneyOnly, State, TypedNaira } from '../components/naira/parts';
import { useBack } from '../components/naira/useBack';
import { SavedRecipients, SaveRecipientSwitch } from '../components/SavedRecipients';
import { useWallet } from '../components/WalletProvider';
import { useNetwork } from '../hooks/useNetwork';
import { useSavedRecipients } from '../hooks/useSavedRecipients';
import {
  NIGERIAN_BANKS,
  POPULAR_BANKS,
  bankName,
  bankSlug,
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
import { NotEnoughToSend, orderNoted, paidOnLedger, payOrder, previewSpendFee, settleOrder } from '../services/orderPay';
import { consumeCashOutHandoff } from '../lib/cashOutHandoff';
import { saveNairaOrder } from '../lib/nairaOrders';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import type { PlatformFee } from '../lib/platformFee';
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
  if (s.includes('wallet worker') || s === 'initiated') return 'Waiting for your USDC to come in.';
  if (s.includes('bank queue')) return 'Your USDC is there. The naira goes to the bank now.';
  if (s.includes('disbursed')) return 'The naira is on its way into the account.';
  if (s.includes('settled')) return 'The naira is in the account.';
  // Before `failed`: the backend sends a refund as "refunded (failed)" so older
  // builds can finish the order, and a refund is not the same as a failed payout.
  if (s.includes('refund')) return 'Your USDC was sent back to your spending account.';
  if (s.includes('timeout') || s.includes('expire')) return 'No USDC came in time, so the order is over.';
  if (s.includes('cancel') || s.includes('revers')) return 'It was cancelled. USDC that came in is sent back.';
  if (s.includes('failed')) return 'The bank did not take it.';
  return 'It is under way.';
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
  const { small } = useMeasures();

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
   * Why it is not known whether this order is paid: its answer got lost, or it is
   * resumed and has no payment written down. Nothing is offered to pay, and nothing
   * is called unpaid, until the network has said.
   */
  const [asking, setAsking] = useState<null | 'lost' | 'resumed'>(null);

  /** Saves the paid state beside the order, so leaving the screen, or closing the app, cannot offer Pay for the same deposit a second time. */
  const notePaid = useCallback(async (paid: OfframpOrder, hash: string) => {
    setPayHash(hash);
    setAsking(null);
    void saveNairaOrder({
      kind: 'cashout',
      orderId: paid.id,
      amountNGN: paid.amountNGN,
      amountCrypto: paid.amountStableCoin,
      asset: (paid.coin || 'usdc').toLowerCase(),
      status: paid.status,
      txHash: hash,
      readToken: paid.accessToken,
    });
    await rememberActiveOrder(paid.id, paid.accessToken, hash);
    await orderNoted('cashout', hash);
  }, []);

  useEffect(() => {
    if (!asking || !order) return;
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      try {
        const found = await settleOrder('cashout');
        if (!here) return;
        if (found.is === 'went-through' && found.orderId === order.id) return void notePaid(order, found.hash);
        if (found.is !== 'not-yet') {
          // A payment that is not written down here is looked for in the ledger.
          const mine = (await Promise.all([getFeePayerAddress(), getWalletAddress()])).filter((one): one is string => !!one);
          const hash = order.walletAddress ? await paidOnLedger(order.walletAddress, mine, createdAt ?? 0) : null;
          if (!here) return;
          if (hash) return void notePaid(order, hash);
          if (asking === 'lost') setError('Your payment did not go through, and nothing left your wallet. You can pay again.');
          return setAsking(null);
        }
      } catch {
        // No answer: nobody knows yet.
      }
      if (here) timer = setTimeout(() => void ask(), 4_000);
    };
    void ask();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [asking, order, createdAt, notePaid]);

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
      const paid = await payOrder({
        kind: 'cashout',
        orderId: order.id,
        network: 'mainnet',
        to: order.walletAddress,
        amount: String(amountOverride ?? order.amountStableCoin),
        asset: { code: 'USDC', issuer: USDC_MAINNET_ISSUER },
        deploy: wallet.deploy,
      });
      if (paid.is === 'not-yet') setAsking('lost');
      else await notePaid(order, paid.hash);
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
    setAsking(null);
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
      else setAsking('resumed');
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
              'Veil cannot follow an earlier cash-out here any more. It still completes: look at Activity, or at the messages of your bank.',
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
  // `payOrder` uses, so what is shown is what is taken. Null means nothing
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
      setAsking(null);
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
              'This takes longer than usual. Your cash-out may have been made all the same, so look at Activity before you start another.'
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
              'Veil cannot follow this cash-out on this phone any more. It still completes: the message of your bank is the receipt.',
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

  // Searching, as a state rather than a side effect of a non-empty box: it is
  // what swaps the POPULAR chips for the results panel.
  const query = bankQuery.trim().toLowerCase();
  const searching = query !== '';

  // A deposit sent from another wallet, or by an older app version, has no hash
  // here, but the provider's status shows that it arrived.
  const paidRef =
    payHash ?? (/bank queue|disbursed|settled/i.test(status) ? 'deposit-seen' : null);
  const unknown = asking !== null && paidRef === null;
  const expired = !unknown && isOrderExpired(secondsLeft, paidRef);
  const payDisabled = unknown && !busy ? 'checking' : payDisabledReason({
    busy,
    payHash: paidRef,
    secondsLeft,
    statusReadSucceeded,
  });
  const statusText = unknown
    ? asking === 'lost'
      ? 'Your payment was sent, and nobody has confirmed it yet. Do not pay again: Veil keeps asking.'
      : 'Veil is looking whether this order was paid already. If you have sent the USDC, it still completes.'
    : expired
    ? 'No USDC came in time, so the order is over.'
    : payHash !== null &&
        (status === 'initiated' ||
          status.toLowerCase().includes('wallet worker') ||
          isFailure(status))
      ? 'Your USDC is sent. The naira goes to the bank next.'
      : describeStatus(status);
  // Matched on the short name too, so typing "kuda" finds "Kuda Microfinance
  // Bank" and "gt" finds GTBank.
  const found = searching
    ? NIGERIAN_BANKS.filter(
        (b) =>
          b.name.toLowerCase().includes(query) ||
          (b.short ?? '').toLowerCase().includes(query),
      )
    : [];

  const leave = useCallback(() => (router.canGoBack?.() ? router.back() : router.replace('/')), [router]);
  const toAmount = useCallback(() => setStep('amount'), []);
  const toBank = useCallback(() => setStep('bank'), []);
  const before = step === 'bank' ? toAmount : step === 'review' && !busy ? toBank : null;
  useBack(before);
  const [elsewhere, setElsewhere] = useState(false);
  const rateWords = (per: number) => `${naira(per)} for 1 USDC`;

  if (mainnetOnly) {
    return (
      <RealMoneyOnly title="Cash out" shout="Naira come from real money" testID="cash-out-real-money">
        There is no test naira. On the main network you send USDC from here, and naira come into any Nigerian bank account.
      </RealMoneyOnly>
    );
  }

  if (step === 'bank') {
    return (
      <Screen
        testID="cash-out-bank"
        keyboard
        head={<Head title="Cash out" onBack={toAmount} />}
        footOn="sand"
        foot={
          <View style={styles.foot}>
            {error ? <Note tone="bad" testID="cash-out-error">{error}</Note> : null}
            <Button label={busy ? 'Asking the bank' : 'Go on'} busy={busy} disabled={!verified} onPress={() => setStep('review')} testID="cash-out-to-review" />
          </View>
        }
      >
        <Block on="sand">
          <Words as="heading">Which account?</Words>
          <SavedRecipients
            choices={savedBanks.recipients.map((item) => ({ key: `${item.bankCode}:${item.accountNumber}`, label: item.bankName, detail: item.accountNumber }))}
            onPick={(key) => {
              const item = savedBanks.recipients.find((entry) => `${entry.bankCode}:${entry.accountNumber}` === key);
              if (!item) return;
              clearVerification();
              setBankCode(item.bankCode);
              setAccountNumber(item.accountNumber);
              setLookup((n) => n + 1);
            }}
            onRemove={(key) => {
              const item = savedBanks.recipients.find((entry) => `${entry.bankCode}:${entry.accountNumber}` === key);
              if (item) void savedBanks.remove(item).catch(() => undefined);
            }}
          />
          <Field
            label="Account number, ten digits"
            placeholder="Account number"
            value={accountNumber}
            onChange={(t) => {
              setAccountNumber(t.replace(/[^0-9]/g, ''));
              clearVerification();
            }}
            input={{ keyboardType: 'number-pad', maxLength: 10 }}
            after={<Words as="detail" muted num style={styles.counter}>{`${accountNumber.length} of 10`}</Words>}
            style={styles.field}
            testID="cash-out-account"
          />
          {bankCode ? (
            <View style={styles.bank}>
              <BankMark bank={{ name: bankName(bankCode), slug: bankSlug(bankCode) }} size={32} />
              <Words as="name" style={styles.grow}>{bankName(bankCode)}</Words>
              <TextLink
                label="Change"
                hint="Choose another bank"
                onPress={() => {
                  setBankCode('');
                  setBankQuery('');
                  clearVerification();
                }}
                testID="cash-out-change-bank"
              />
            </View>
          ) : (
            <>
              <Field label="Search for the bank" placeholder="Which bank?" value={bankQuery} onChange={setBankQuery} before={<Icon name="search" size={20} />} testID="cash-out-bank-search" />
              {searching && !found.length ? (
                <Words muted style={styles.above}>{`No bank is called “${bankQuery.trim()}”. Try its short name, like GTBank or UBA.`}</Words>
              ) : (
                (searching ? found : POPULAR_BANKS).map((b, i) => (
                  <Row
                    key={b.code}
                    first={!i}
                    high={56}
                    left={<BankMark bank={b} size={32} />}
                    name={searching ? b.name : (b.short ?? b.name)}
                    label={b.name}
                    onPress={() => {
                      setBankCode(b.code);
                      setBankQuery('');
                    }}
                    testID={`bank-${b.code}`}
                  />
                ))
              )}
            </>
          )}
          {/* Whose account it is, by the bank's own answer. */}
          {verified ? (
            <Note tone="good" style={styles.above} testID="cash-out-owner">{`The bank says this account belongs to ${verified.accountName}.`}</Note>
          ) : null}
        </Block>
      </Screen>
    );
  }

  if (step === 'review' && verified) {
    return (
      <Screen
        testID="cash-out-review"
        head={<Head title="Cash out" onBack={busy ? leave : toBank} />}
        footOn="sand"
        foot={
          <View style={styles.foot}>
            {error ? <Note tone="bad" testID="cash-out-error">{error}</Note> : null}
            <Button label={busy ? 'Making the order' : 'Make the order'} busy={busy} onPress={() => void handleCreateOrder()} testID="cash-out-create" />
          </View>
        }
      >
        <Block on="sand">
          <Words as="heading">They get</Words>
          <Figure size={small ? 84 : 120} testID="cash-out-gets">{naira(ngn)}</Figure>
          <View style={styles.above}>
            <Line name="To" value={verified.accountName} />
            <Line name="Bank" value={verified.bankName || bankName(verified.bankCode)} />
            <Line name="Account" value={verified.accountNumber} />
            {estimatedUsdc !== null ? <Line name="You send, about" value={`${coins(estimatedUsdc, 'usdc')} USDC`} /> : null}
            {rate ? <Line name="Rate" value={rateWords(order?.rate || rate)} /> : null}
            <Line name="Network fee" value="Under 0.01 XLM" />
            {veilFee ? <Line name="Veil fee" value={`${veilFee.amount} ${veilFee.assetCode}`} /> : null}
          </View>
          <Hairline />
          <SaveRecipientSwitch value={saveForNextTime} onChange={setSaveForNextTime} />
          <Words as="detail" muted>Nothing is paid yet. The order fixes the exact USDC, and then you have ten minutes to pay it.</Words>
        </Block>
      </Screen>
    );
  }

  if (step === 'deposit' && order) {
    const paid = paidRef !== null;
    if (expired) {
      return (
        <State
          title="Cash out"
          onBack={leave}
          testID="cash-out-expired"
          shout="This order is over"
          words="No USDC came in time. Nothing left this wallet."
          foot={
            <>
              <Button label="Start a new cash-out" disabled={busy} onPress={cancelOrder} testID="cash-out-new" />
              <Button outline label="Back to Home" onPress={leave} />
            </>
          }
        />
      );
    }
    return (
      <Screen
        testID="cash-out-deposit"
        head={<Head title="Cash out" onBack={leave} />}
        footOn="sand"
        foot={
          <View style={styles.foot}>
            {error ? <Note tone="bad" testID="cash-out-error">{error}</Note> : null}
            {paid ? (
              <Button label="Back to Home" onPress={leave} testID="cash-out-home" />
            ) : (
              <>
                {sendableInstead !== null ? (
                  <Button label={busy ? 'Waiting for your passkey' : `Send all ${sendableInstead} USDC`} busy={busy} onPress={() => void payFromWallet(sendableInstead)} testID="cash-out-send-all" />
                ) : (
                  <Button
                    label={busy ? 'Waiting for your passkey' : payDisabled === 'checking' ? 'Asking how it stands' : `Pay ${order.amountStableCoin} USDC`}
                    busy={busy}
                    disabled={!busy && payDisabled !== null}
                    onPress={() => void payFromWallet()}
                    testID="cash-out-pay"
                  />
                )}
                {busy || unknown ? null : <Button outline label="Cancel the order" onPress={cancelOrder} testID="cash-out-cancel" />}
              </>
            )}
          </View>
        }
      >
        <Block on="sand">
          <View style={styles.bank}>
            <Words as="heading" style={styles.grow}>{paid ? 'On its way' : unknown ? 'Not known yet' : 'Pay this now'}</Words>
            {paid || unknown || secondsLeft === null ? null : <Words as="label" num testID="cash-out-left">{`${clock(secondsLeft)} left`}</Words>}
          </View>
          <Figure size={small ? 84 : 120} unit="USDC" testID="cash-out-amount">{String(order.amountStableCoin)}</Figure>
          <View style={styles.above}>
            <Line name="They get, about" value={naira(order.amountNGN)} />
            {order.rate ? <Line name="Rate" value={rateWords(order.rate)} /> : null}
          </View>
          <Words live style={styles.above} testID="cash-out-status">{statusText}</Words>
          {statusRefreshFailed ? <Words as="detail" muted live>Veil cannot ask how it stands just now. It keeps trying.</Words> : null}
          {paid ? (
            <Words as="detail" muted>You can close the app. It goes on by itself.</Words>
          ) : unknown ? null : (
            <>
              <Words as="detail" muted>If less arrives, the naira are as much less.</Words>
              <TextLink label="Pay it from another wallet" onPress={() => setElsewhere(true)} testID="cash-out-elsewhere" />
            </>
          )}
        </Block>
        <Sheet visible={elsewhere} onClose={() => setElsewhere(false)} title="Pay it from another wallet" testID="cash-out-address-sheet">
          <Words muted style={styles.above}>{`Send ${order.amountStableCoin} USDC, on Stellar, to this address before the time is over. No memo.`}</Words>
          <Address label="Where the USDC goes" style={styles.address}>{order.walletAddress}</Address>
          <Button label="Copy address" onPress={() => copy(order.walletAddress, 'The address is copied.')} testID="cash-out-copy" />
        </Sheet>
      </Screen>
    );
  }

  if (step === 'done') {
    const refunded = status.toLowerCase().includes('refund');
    const failed = isFailure(status);
    // It was paid and the provider says "failed": what became of the money is not known here.
    const unsure = failed && !refunded && payHash !== null;
    return (
      <State
        title="Cash out"
        on={failed ? 'sand' : 'teal'}
        onBack={leave}
        testID="cash-out-done"
        shout={!failed ? 'It is paid out' : refunded ? 'It came back' : unsure ? 'It is looked into' : 'It did not work out'}
        words={unsure ? 'Your USDC was sent, and the payout is being checked. Look at Activity, or at the messages of your bank.' : describeStatus(status)}
        foot={<Button label="Done" onPress={leave} testID="cash-out-home" />}
      >
        {!failed && order ? <Figure size={small ? 84 : 120}>{naira(order.amountNGN)}</Figure> : null}
        <View>
          {verified ? (
            <>
              <Line name="To" value={verified.accountName} />
              <Line name="Bank" value={verified.bankName || bankName(verified.bankCode)} />
              <Line name="Account" value={verified.accountNumber} />
            </>
          ) : null}
          {order && payHash !== null ? <Line name="You sent" value={`${order.amountStableCoin} USDC`} /> : null}
          {order?.rate ? <Line name="Rate" value={rateWords(order.rate)} /> : null}
        </View>
        {failed && !refunded ? <Words as="detail" muted>USDC that came in is sent back to your spending account.</Words> : null}
      </State>
    );
  }

  return (
    <Screen
      testID="cash-out-form"
      keyboard
      head={<Head title="Cash out" />}
      footOn="sand"
      foot={
        <View style={styles.foot}>
          {error ? <Note tone="bad" testID="cash-out-error">{error}</Note> : null}
          <Button label={ngn > 0 ? 'Go on' : 'Type an amount'} disabled={!(ngn > 0) || overBalance} onPress={() => setStep('bank')} testID="cash-out-continue" />
        </View>
      }
    >
      <Block on="sand">
        <Words as="heading">They get</Words>
        <TypedNaira
          value={amountNGN}
          onChange={(t) => setAmountNGN(t.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1'))}
          input={{ keyboardType: 'decimal-pad' }}
          label="Amount in naira"
          testID="cash-out-typed"
        />
        {overBalance && maxNGN !== null ? (
          <Note tone="bad" testID="cash-out-too-much">{`That is more than this wallet holds. The most is ${naira(maxNGN)}.`}</Note>
        ) : null}
        {maxNGN !== null && maxNGN > 0 ? <SmallButton outline label={`All of it, ${naira(maxNGN)}`} onPress={() => setAmountNGN(String(maxNGN))} style={styles.start} testID="cash-out-max" /> : null}
        <View style={styles.above}>
          {/* Not read: no figure, and no line that pretends to one. */}
          {usdcBalance === null ? null : <Line name="In this wallet" value={`${coins(usdcBalance, 'usdc')} USDC`} testID="cash-out-has" />}
          <Rate state={rateState} words={rate ? rateWords(rate) : ''} again={loadRate} />
          {estimatedUsdc !== null ? <Line name="You send, about" value={`${coins(estimatedUsdc, 'usdc')} USDC`} testID="cash-out-costs" /> : null}
        </View>
        <Words as="detail" muted style={styles.above}>The rate is fixed when the order is made, not before.</Words>
      </Block>
    </Screen>
  );
}

const styles = StyleSheet.create({
  foot: { gap: 12 },
  above: { marginTop: 8 },
  field: { marginTop: 8, marginBottom: 12 },
  counter: { marginRight: 8 },
  bank: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
  grow: { flex: 1 },
  start: { alignSelf: 'flex-start', marginTop: 8 },
  address: { marginVertical: 16 },
});
