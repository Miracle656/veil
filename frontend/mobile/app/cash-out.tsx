import { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, StyleSheet, View, type ScrollView } from 'react-native';
import { useRouter } from 'expo-router';

import { BankMark } from '../components/BankMark';
import { Address, Block, Button, Field, Hairline, Head, Icon, Keypad, Line, Note, Row, Screen, Sheet, TextLink, Words } from '../components/kit';
import { when } from '../components/money/words';
import { clock, coins, copy, feeWords, KeyedNaira, naira, Rate, RealMoneyOnly, State, StepFigure } from '../components/naira/parts';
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
  OfframpOrderUnreadable,
  activeOrder,
  forgetActiveOrder,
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
  CASH_OUT_ORDER_TTL_SECONDS,
  CASH_OUT_POLL_ERROR_NOTICE_AFTER,
  cashOutStand,
  hasUsdc,
  isCashOutOver,
  isOrderExpired,
  isPaidFor,
  orderSecondsLeft,
  payDisabledReason,
  type CashOutStand,
} from '../lib/cashOutOrderState';
import { NotEnoughToSend, orderNoted, paidOnLedger, payOrder, previewSpendFee, settleOrder } from '../services/orderPay';
import { consumeCashOutHandoff } from '../lib/cashOutHandoff';
import { USUAL_FEE, firstFee } from '../lib/feeSaid';
import { getNairaOrder, saveNairaOrder, updateNairaOrder, wentIn } from '../lib/nairaOrders';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import type { PlatformFee } from '../lib/platformFee';
import { withTimeLimit } from '../shared/lib/txUnconfirmed';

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

/** An end that is read this soon after the answer before it is told as of now. */
const JUST_NOW_MS = 60_000;

const newKey = () => `veil_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

/** The fee is shown before it is signed. When nobody says what it is in this time, there is none. */
const FEE_LIMIT_MS = 10_000;

/**
 * How an order that waits, moves or stopped half way is told. What has only begun is
 * told as begun, and nothing is called paid out here.
 *
 * `paid`: the USDC went into it, from here or from another wallet.
 */
function tell(stand: CashOutStand, paid: boolean): { heading: string; words: string } {
  switch (stand) {
    case 'waiting':
      return paid
        ? { heading: 'On its way', words: 'Your USDC is sent. The naira go to the bank next.' }
        : { heading: 'Pay this now', words: 'Waiting for your USDC to come in.' };
    case 'bank':
      return { heading: 'On its way', words: 'Your USDC is there. The naira go to the bank now.' };
    case 'sent':
      return { heading: 'On its way to the bank', words: 'The bank was told to pay. Veil does not know yet that the naira are in the account.' };
    case 'returning':
      return { heading: 'On its way back', words: 'Your USDC is being sent back.' };
    case 'cancelling':
      return { heading: 'Being cancelled', words: paid ? 'The order is being cancelled. Your USDC is not back yet.' : 'The order is being cancelled. Do not pay it any more.' };
    case 'failed':
      return { heading: 'The payout failed', words: paid ? UNKNOWN_END : NOT_FROM_HERE };
    case 'cancelled':
    case 'expired':
      return { heading: 'It was not paid out', words: paid ? UNKNOWN_END : NOT_FROM_HERE };
    case 'unknown':
      return { heading: 'Not clear yet', words: paid ? 'Your USDC was sent. Veil does not understand how the order stands, and keeps asking.' : 'Veil does not understand how this order stands, so it offers no payment. It keeps asking.' };
    default:
      return { heading: 'On its way', words: 'It is under way.' };
  }
}
const UNKNOWN_END = 'Your USDC was sent. Veil does not know yet what became of it, and keeps asking.';
const NOT_FROM_HERE = 'No USDC left this wallet for it.';

/** What there is to do while one waits. No time is promised, because nobody gives one. */
function meanwhile(stand: CashOutStand): string[] {
  if (stand === 'returning' || stand === 'cancelling') {
    return ['You can close the app. Activity shows how it stands, under “In naira”, and the USDC when it is back.', 'Do not pay this order again.'];
  }
  if (!ON_THE_WAY.includes(stand)) return ['You can close the app. Activity shows how it stands, under “In naira”. Look also at the messages of your bank.'];
  return ['You can close the app. It goes on by itself, and Activity shows how it stands, under “In naira”.', 'If it takes long, look first at the messages of your bank. Do not pay this order again.'];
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
  const body = useRef<ScrollView>(null);

  // Mainnet only: the deposit wallets are mainnet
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

  /** USDC went into this order, or may have: a payment is out, or the server said that it came in. */
  const moneyIn = useRef(false);
  /** The Veil fee that was signed with the payment, in USDC. */
  const [feePaid, setFeePaid] = useState<number | null>(null);
  /** When the end was read, and whether this screen was asking when it came. */
  const [ended, setEnded] = useState<{ at: number; seen: boolean } | null>(null);
  const [bankKnown, setBankKnown] = useState<string | null>(null);
  const [nameKnown, setNameKnown] = useState<string | null>(null);
  /** When the server last answered about the order. */
  const answeredAt = useRef(0);
  /** What was sent, when the wallet held a little less than the order. */
  const [sent, setSent] = useState<number | null>(null);
  /**
   * There is an order from before, and nobody has said yet how it stands. No blank form
   * is shown in its place: that would look as if it were gone.
   */
  const [earlier, setEarlier] = useState<null | 'asking' | 'silent' | 'in-doubt'>(null);
  const earlierId = useRef<string | null>(null);

  /** Saves the paid state beside the order, so leaving the screen, or closing the app, cannot offer Pay for the same deposit a second time. */
  const notePaid = useCallback(async (paid: OfframpOrder, hash: string, fee?: string) => {
    moneyIn.current = true;
    setPayHash(hash);
    setAsking(null);
    if (fee) setFeePaid(Number(fee));
    void saveNairaOrder({
      kind: 'cashout',
      orderId: paid.id,
      amountNGN: paid.amountNGN,
      amountCrypto: paid.amountStableCoin,
      asset: (paid.coin || 'usdc').toLowerCase(),
      status: paid.status,
      txHash: hash,
      veilFee: fee ? Number(fee) : undefined,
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
        if (found.is === 'went-through' && found.orderId === order.id) return void notePaid(order, found.hash, found.fee);
        if (found.is === 'not-yet' && found.orderId === order.id) moneyIn.current = true;
        if (found.is !== 'not-yet') {
          // A payment that is not written down here is looked for in the ledger.
          const mine = (await Promise.all([getFeePayerAddress(), getWalletAddress()])).filter((one): one is string => !!one);
          const hash = order.walletAddress ? await paidOnLedger(order.walletAddress, mine, createdAt ?? 0) : null;
          if (!here) return;
          if (hash) return void notePaid(order, hash);
          if (asking === 'lost') moneyIn.current = false;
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
        veilFee: veilFee ?? null,
        ...(createdAt !== null && { before: createdAt + CASH_OUT_ORDER_TTL_SECONDS * 1000 }),
      });
      if (amountOverride !== undefined) setSent(amountOverride);
      if (paid.is === 'not-yet') {
        moneyIn.current = true;
        setAsking('lost');
      } else await notePaid(order, paid.hash, paid.fee);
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
   * Begin a new cash-out, away from this order.
   *
   * There is no cancel call, and none is needed: an order nobody pays expires on its
   * own after 10 minutes, and no money has moved. One that was paid stays in Activity,
   * where Veil goes on asking about it. A new idempotency key is minted so the next
   * order is a new one, not a replay.
   */
  const cancelOrder = () => {
    void forgetActiveOrder();
    setOrder(null);
    setStatus('initiated');
    setPayHash(null);
    moneyIn.current = false;
    setFeePaid(null);
    setEnded(null);
    setBankKnown(null);
    setNameKnown(null);
    setSent(null);
    earlierId.current = null;
    setEarlier(null);
    setAsking(null);
    setSendableInstead(null);
    setCreatedAt(null);
    setSecondsLeft(null);
    setStatusReadSucceeded(false);
    setStatusRefreshFailed(false);
    setError(null);
    idempotencyKey.current = newKey();
    setStep('amount');
  };

  /** Begins anew while nobody answers about the order from before. Its payment is written down with it first. */
  const leaveEarlier = async () => {
    const id = earlierId.current;
    const last = await settleOrder('cashout').catch(() => null);
    if (id && last && last.is !== 'nothing' && last.orderId === id) {
      if (last.is === 'not-yet') return setEarlier('in-doubt');
      if (last.is === 'went-through') {
        await updateNairaOrder('cashout', id, { txHash: last.hash });
        await orderNoted('cashout', last.hash);
      }
    }
    cancelOrder();
  };

  // The idempotency key is generated ONCE per attempt and reused on retry.
  // A fresh key on a retry is how one order becomes two, and the second one
  // also gets paid for. Another amount or account is another order: the server
  // refuses a key that it knows for something else.
  const idempotencyKey = useRef<string>(newKey());
  const keyIsFor = useRef<string | null>(null);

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
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    // Not any more once the person began anew.
    let id: string | null = null;
    const left = () => !here || earlierId.current !== id;
    const resume = async () => {
      const saved = await activeOrder();
      if (!saved || left()) return;
      // Restore the saved deposit hash even before the status read returns, so
      // a paid order never offers Pay again on return.
      if (id === null) {
        earlierId.current = id = saved.id;
        setEarlier('asking');
        if (saved.payHash) setPayHash(saved.payHash);
        else setAsking('resumed');
      }
      const kept = await getNairaOrder('cashout', saved.id);
      if (left()) return;
      moneyIn.current = !!saved.payHash || (kept !== null && wentIn(kept));
      if (kept?.veilFee) setFeePaid(kept.veilFee);
      if (kept?.bankName) setBankKnown(kept.bankName);
      if (kept?.accountName) setNameKnown(kept.accountName);
      try {
        const live = await getOrderStatus(saved.id, saved.token);
        if (left()) return;
        const word = live.status || kept?.status || '';
        answeredAt.current = Date.now();
        setStatusReadSucceeded(true);
        setStatus(word);
        void saveNairaOrder({
          kind: 'cashout',
          orderId: live.id,
          amountNGN: live.amountNGN,
          amountCrypto: live.amountStableCoin,
          asset: 'usdc',
          status: word,
          // The log drops it when the order is over.
          readToken: saved.token,
        });
        setOrder({
          id: live.id,
          walletAddress: live.depositAddress ?? '',
          coinType: '',
          chain: 'stellar',
          coin: 'usdc',
          amountStableCoin: live.amountStableCoin,
          amountNGN: live.amountNGN,
          rate: live.rate ?? 0,
          status: word,
          // The status read does not return the token; it came from storage and
          // the poll below needs it again.
          accessToken: saved.token,
        });
        // Both come from the backend now. Without them a resumed order showed
        // "₦0 / USDC" and a countdown with no start — a dash where the minutes
        // belong, which reads as an order that has expired when it has not.
        if (live.createdAt) setCreatedAt(new Date(live.createdAt).getTime());
        const stand = cashOutStand(word);
        if (hasUsdc(stand)) moneyIn.current = true;
        // A payment of this order can be out without an answer, from before the app was closed.
        if (!moneyIn.current && isCashOutOver(stand, false)) {
          const sent = await settleOrder('cashout').catch(() => null);
          if (left()) return;
          moneyIn.current = !!sent && (sent.is === 'not-yet' || sent.is === 'went-through') && sent.orderId === live.id;
        }
        if (isCashOutOver(stand, moneyIn.current)) {
          setEnded({ at: kept?.endedAt ?? Date.now(), seen: false });
          setStep('done');
          setEarlier(null);
          void forgetActiveOrder();
          return;
        }
        setStep('deposit');
        setEarlier(null);
      } catch (err) {
        if (left()) return;
        if (err instanceof OfframpOrderUnreadable) {
          // The pointer is no good — an order created before this app build
          // kept the token, or one whose token was superseded by a retry. It
          // will still settle; we just cannot follow it here, and keeping the
          // pointer would mean failing this read on every single launch.
          void forgetActiveOrder();
          setEarlier(null);
          setPayHash(null);
          setAsking(null);
          setError('Veil cannot follow an earlier cash-out on this phone any more. If you paid for it, it goes on all the same: look at the messages of your bank.');
          return;
        }
        // Nobody answers: the page says that there is an order, and asks again.
        setEarlier((one) => (one === 'in-doubt' ? one : 'silent'));
        timer = setTimeout(() => void resume(), POLL_MS);
      }
    };
    void resume();
    return () => {
      here = false;
      clearTimeout(timer);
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

  // Shown on the check and again beside the button that pays. What is shown there is what
  // is signed: it goes along to `payOrder`, which asks for no other. Null means nothing
  // will be charged, the usual case, since paying from the Veil smart wallet is free and
  // only the spending account carries a fee. Undefined: it is being asked for.
  const [veilFee, setVeilFee] = useState<PlatformFee | null | undefined>(undefined);
  const toPay = step === 'review' ? estimatedUsdc : step === 'deposit' && order && payHash === null ? (sendableInstead ?? order.amountStableCoin) : null;
  useEffect(() => {
    if (!toPay) return;
    let cancelled = false;
    setVeilFee(undefined);
    void (async () => {
      const fee = await withTimeLimit(
        previewSpendFee({ amount: String(toPay), asset: { code: 'USDC', issuer: USDC_MAINNET_ISSUER } }),
        FEE_LIMIT_MS,
      ).catch(() => null);
      if (!cancelled) setVeilFee(fee);
    })();
    return () => {
      cancelled = true;
    };
  }, [toPay]);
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
      const what = [ngn, verified.bankCode, verified.accountNumber].join(':');
      if (keyIsFor.current !== null && keyIsFor.current !== what) idempotencyKey.current = newKey();
      keyIsFor.current = what;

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
      const word = created.status || 'initiated';
      setOrder({ ...created, status: word });
      setStatus(word);
      // One that was made at an earlier try has less than ten minutes left: the first answer says since when.
      setCreatedAt(created.replayed ? null : Date.now());
      answeredAt.current = Date.now();
      setPayHash(null);
      moneyIn.current = false;
      setFeePaid(null);
      setEnded(null);
      setAsking(null);
      setSendableInstead(null);
      setSent(null);
      setStatusReadSucceeded(!created.replayed);
      setStatusRefreshFailed(false);
      void saveNairaOrder({
        kind: 'cashout',
        orderId: created.id,
        amountNGN: created.amountNGN,
        amountCrypto: created.amountStableCoin,
        asset: (created.coin || 'usdc').toLowerCase(),
        status: word,
        bankName: verified.bankName || bankName(verified.bankCode),
        accountName: verified.accountName,
        readToken: created.accessToken,
      });
      void rememberActiveOrder(created.id, created.accessToken);
      // So the activity feed can say "Sent to cash out" rather than a transfer
      // to an unknown address.
      void rememberDepositAddress(created.walletAddress);
      setStep('deposit');
    } catch (err) {
      setError(
        err instanceof OfframpUnavailable
          ? 'Cash out is unavailable right now. Try again shortly.'
          : err instanceof OfframpTimeout
            ? // Nobody knows whether the order exists. The same key goes along again,
              // so another press makes no second one.
              'This takes longer than usual. Nothing is paid. Press the button again: it goes on with the same order.'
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
        if (s.status) setStatus(s.status);
        const since = s.createdAt ? new Date(s.createdAt).getTime() : NaN;
        if (Number.isFinite(since)) setCreatedAt((one) => one ?? since);
        const lastAsked = answeredAt.current;
        answeredAt.current = Date.now();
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
          ...(s.status && { status: s.status }),
        });
        if (!s.status) return;
        const stand = cashOutStand(s.status);
        if (hasUsdc(stand)) moneyIn.current = true;
        if (isCashOutOver(stand, moneyIn.current)) {
          setEnded({ at: Date.now(), seen: Date.now() - lastAsked < JUST_NOW_MS });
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
              'Veil cannot follow this cash-out on this phone any more. If you paid for it, it goes on all the same: look at the messages of your bank.',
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

  const stand = cashOutStand(status);
  // A deposit sent from another wallet, or by an older app version, has no hash
  // here, but the server's word shows that nobody waits for it any more.
  const paidRef = payHash ?? (isPaidFor(stand) ? 'deposit-seen' : null);
  const unknown = asking !== null && paidRef === null;
  // While the passkey is asked for, a payment may be about to leave.
  const expired = !busy && !unknown && isOrderExpired(secondsLeft, paidRef);
  const payDisabled = unknown && !busy ? 'checking' : payDisabledReason({
    busy,
    payHash: paidRef,
    secondsLeft,
    statusReadSucceeded,
  });
  const told = unknown
    ? {
        heading: 'Not known yet',
        words:
          asking === 'lost'
            ? 'Your payment was sent, and nobody has confirmed it yet. Do not pay again: Veil keeps asking.'
            : 'Veil is looking whether this order was paid already. If you have sent the USDC, do not send it again.',
      }
    : tell(stand, payHash !== null || moneyIn.current || hasUsdc(stand));
  // What comes in the place of "Pay this now" begins at its top too.
  const { heading } = told;
  useEffect(() => {
    if (step === 'deposit') body.current?.scrollTo?.({ y: 0, animated: false });
  }, [step, heading]);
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
  const whom = verified?.accountName ?? nameKnown;
  const bank = verified ? verified.bankName || bankName(verified.bankCode) : bankKnown;
  const rateWords = (per: number) => `${naira(per)} for 1 USDC`;

  if (mainnetOnly) {
    return (
      <RealMoneyOnly title="Cash out" shout="Naira come from real money" testID="cash-out-real-money">
        There is no test naira. On the main network you send USDC from here, and naira come into any Nigerian bank account.
      </RealMoneyOnly>
    );
  }

  if (earlier && step === 'amount') {
    return (
      <State
        key="earlier"
        title="Cash out"
        onBack={leave}
        testID="cash-out-earlier"
        shout="Asking how it stands"
        words={
          earlier === 'asking'
            ? 'You have a cash-out that was not over when you left.'
            : earlier === 'in-doubt'
              ? 'You have a cash-out that was not over when you left. A payment for it was sent, and nobody has confirmed it yet. Wait until Veil knows.'
              : 'You have a cash-out that was not over when you left. Veil cannot ask how it stands just now, and keeps trying.'
        }
        foot={
          <>
            <Button label="Back to Home" onPress={leave} testID="cash-out-home" />
            {earlier === 'asking' ? null : <Button outline label="Start a new cash-out" onPress={() => void leaveEarlier()} testID="cash-out-new" />}
          </>
        }
      >
        {earlier === 'asking' ? null : <Words as="detail" muted>Do not pay it again. Activity keeps it, under “In naira”.</Words>}
      </State>
    );
  }

  if (step === 'bank') {
    return (
      <Screen
        key="bank"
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
          <View style={styles.top}>
            <Words as="heading" style={styles.grow}>Which account?</Words>
          </View>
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
              const digits = t.replace(/[^0-9]/g, '');
              setAccountNumber(digits);
              clearVerification();
              // All ten are there: the banks under the keyboard are what is needed next.
              if (digits.length === 10) Keyboard.dismiss();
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
                style={styles.middle}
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
        key="review"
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
          <View style={styles.top}>
            <Words as="heading" style={styles.grow}>Into the bank, about</Words>
          </View>
          <StepFigure testID="cash-out-gets">{naira(ngn)}</StepFigure>
          <View style={styles.above}>
            {estimatedUsdc !== null ? <Line name="You send, about" value={`${coins(estimatedUsdc, 'usdc')} USDC`} /> : null}
            {veilFee ? <Line name="Veil fee" value={feeWords(veilFee.amount, veilFee.assetCode)} testID="cash-out-fee" /> : null}
            <Line name="Network fee" value={USUAL_FEE} />
            <Line name="To" value={verified.accountName} />
            <Line name="Bank" value={verified.bankName || bankName(verified.bankCode)} />
            <Line name="Account" value={verified.accountNumber} />
            {rate ? <Line name="Rate" value={rateWords(rate)} /> : null}
          </View>
          <Hairline />
          <SaveRecipientSwitch value={saveForNextTime} onChange={setSaveForNextTime} />
          <Words as="detail" muted>{`Nothing is paid yet. The order fixes the exact USDC, and then you have ten minutes to pay it. ${firstFee()}`}</Words>
        </Block>
      </Screen>
    );
  }

  if (step === 'deposit' && order) {
    const paid = paidRef !== null;
    if (expired) {
      return (
        <State
          key="over"
          title="Cash out"
          onBack={leave}
          testID="cash-out-expired"
          shout="The ten minutes are over"
          words="Nothing left this wallet. If you paid from another wallet, wait: Veil keeps asking."
          foot={
            <>
              <Button label="Start a new cash-out" disabled={busy} onPress={cancelOrder} testID="cash-out-new" />
              <Button outline label="Back to Home" onPress={leave} />
            </>
          }
        />
      );
    }
    // It may have no other end, or take long, so nobody has to wait for it here.
    const canLeaveIt = paid && (['sent', 'returning', 'cancelling', 'failed', 'cancelled', 'expired', 'unknown'].includes(stand) || secondsLeft === 0);
    return (
      <Screen
        key="deposit"
        bodyRef={body as never}
        testID="cash-out-deposit"
        head={<Head title="Cash out" onBack={leave} />}
        footOn="sand"
        foot={
          <View style={styles.foot}>
            {error ? <Note tone="bad" testID="cash-out-error">{error}</Note> : null}
            {paid || unknown ? (
              <>
                <Button label="Back to Home" onPress={leave} testID="cash-out-home" />
                {canLeaveIt ? <Button outline label="Start a new cash-out" onPress={cancelOrder} testID="cash-out-new" /> : null}
              </>
            ) : (
              <>
                <Button
                  label={busy ? 'Waiting for your passkey' : payDisabled === 'checking' ? 'Asking how it stands' : veilFee === undefined ? 'Asking for the fee' : sendableInstead !== null ? `Send all ${sendableInstead} USDC` : `Pay ${order.amountStableCoin} USDC`}
                  busy={busy}
                  // The fee is seen before it is signed.
                  disabled={!busy && (payDisabled !== null || veilFee === undefined)}
                  onPress={() => void payFromWallet(sendableInstead ?? undefined)}
                  testID={sendableInstead !== null ? 'cash-out-send-all' : 'cash-out-pay'}
                />
                {busy ? null : <Button outline label="Cancel the order" onPress={cancelOrder} testID="cash-out-cancel" />}
              </>
            )}
          </View>
        }
      >
        <Block on="sand">
          <View style={styles.top}>
            <Words as="heading" style={styles.grow} testID="cash-out-heading">{told.heading}</Words>
            {paid || unknown || secondsLeft === null ? null : <Words as="label" num testID="cash-out-left">{`${clock(secondsLeft)} left`}</Words>}
          </View>
          <StepFigure unit="USDC" testID="cash-out-amount">{String((paid && sent) || order.amountStableCoin)}</StepFigure>
          <View style={styles.above}>
            <Line name={ON_THE_WAY.includes(stand) ? 'Into the bank, about' : 'The order was for'} value={naira(order.amountNGN)} />
            {paid || unknown ? null : veilFee === undefined ? <Line name="Veil fee" value="Asking" /> : veilFee ? <Line name="Veil fee" value={feeWords(veilFee.amount, veilFee.assetCode)} testID="cash-out-fee" /> : null}
            {(paid || unknown) && whom ? <Line name="To" value={whom} /> : null}
            {(paid || unknown) && bank ? <Line name="Bank" value={bank} /> : null}
            {order.rate ? <Line name="Rate" value={rateWords(order.rate)} /> : null}
          </View>
          <Words live style={styles.above} testID="cash-out-status">{told.words}</Words>
          {statusRefreshFailed ? <Words as="detail" muted live>Veil cannot ask how it stands just now. It keeps trying.</Words> : null}
          {paid ? (
            meanwhile(stand).map((line) => <Words key={line} as="detail" muted style={styles.above}>{line}</Words>)
          ) : unknown ? (
            <Words as="detail" muted style={styles.above}>You can close the app. Veil asks again when you come back.</Words>
          ) : (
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
    const facts = (
      <>
        {stand === 'paid' && whom ? <Line name="To" value={whom} /> : null}
        {stand === 'paid' && bank ? <Line name="Bank" value={bank} /> : null}
        {stand === 'paid' && verified ? <Line name="Account" value={verified.accountNumber} /> : null}
        {order && payHash !== null ? <Line name="You sent" value={`${sent ?? order.amountStableCoin} USDC`} /> : null}
        {payHash !== null && feePaid ? <Line name="Veil fee" value={feeWords(feePaid, 'usdc')} testID="cash-out-fee" /> : null}
        {order?.rate && stand === 'paid' ? <Line name="Rate" value={rateWords(order.rate)} /> : null}
        {/* Nobody says when it happened. Seen from here it is the moment; otherwise it is when Veil read it. */}
        {ended ? <Line name={ended.seen ? 'When' : 'Known since'} value={when(ended.at)} testID="cash-out-when" /> : null}
      </>
    );
    if (stand === 'paid') {
      return (
        <Screen key="done" head={<Head title="Cash out" onBack={leave} />} footOn="teal" foot={<Button label="Done" onPress={leave} testID="cash-out-home" />}>
          <Block on="teal" testID="cash-out-done">
            <View style={styles.top}>
              <Words as="heading" live style={[styles.done, styles.grow]}>It is paid out</Words>
            </View>
            {order ? <StepFigure testID="cash-out-got">{naira(order.amountNGN)}</StepFigure> : null}
            <Words style={styles.above}>The naira are in the account.</Words>
            <View style={styles.above}>{facts}</View>
          </Block>
        </Screen>
      );
    }
    const back = stand === 'returned';
    return (
      <State
        key="done"
        title="Cash out"
        onBack={leave}
        testID="cash-out-done"
        shout={back ? 'It came back' : stand === 'expired' ? 'This order is over' : stand === 'cancelled' ? 'It was cancelled' : 'It did not work out'}
        words={back ? 'Your USDC was sent back to your spending account.' : stand === 'expired' ? 'No USDC came in time, so no naira were paid.' : 'No naira were paid.'}
        foot={<Button label="Done" onPress={leave} testID="cash-out-home" />}
      >
        <View>{facts}</View>
        {back ? null : <Words as="detail" muted>USDC that came in all the same is sent back to your spending account.</Words>}
      </State>
    );
  }

  return (
    <Screen
      key="amount"
      testID="cash-out-form"
      head={<Head title="Cash out" />}
      footOn="sand"
      keys={<Keypad value={amountNGN} onChange={setAmountNGN} decimals={2} />}
      foot={
        <View style={styles.foot}>
          {error ? <Note tone="bad" testID="cash-out-error">{error}</Note> : null}
          <Button label={overBalance && maxNGN !== null ? `The most is ${naira(maxNGN)}` : ngn > 0 ? 'Go on' : 'Type an amount'} disabled={!(ngn > 0) || overBalance} onPress={() => setStep('bank')} testID="cash-out-continue" />
        </View>
      }
    >
      <Block on="sand">
        <View style={styles.top}>
          <Words as="heading" style={styles.grow}>Into the bank</Words>
          {maxNGN !== null && maxNGN > 0 ? <TextLink label="All of it" hint={`Types ${naira(maxNGN)}`} onPress={() => setAmountNGN(String(maxNGN))} style={styles.middle} testID="cash-out-max" /> : null}
        </View>
        <KeyedNaira value={amountNGN} testID="cash-out-typed" />
        <View style={styles.above}>
          {estimatedUsdc !== null ? <Line name="You send, about" value={`${coins(estimatedUsdc, 'usdc')} USDC`} testID="cash-out-costs" /> : null}
          {overBalance && maxNGN !== null ? (
            <Note tone="bad" testID="cash-out-too-much">That is more than this wallet holds.</Note>
          ) : null}
          {/* Not read: no figure, and no line that pretends to one. */}
          {usdcBalance === null ? null : <Line name="In this wallet" value={`${coins(usdcBalance, 'usdc')} USDC`} testID="cash-out-has" />}
          <Rate state={rateState} words={rate ? rateWords(rate) : ''} again={loadRate} />
        </View>
        <Words as="detail" muted style={styles.above}>The rate is fixed when the order is made, not before.</Words>
      </Block>
    </Screen>
  );
}

/** While one of these holds, the naira are still meant for the bank. */
const ON_THE_WAY: CashOutStand[] = ['waiting', 'bank', 'sent', 'moving'];

const styles = StyleSheet.create({
  foot: { gap: 12 },
  above: { marginTop: 8 },
  field: { marginTop: 8, marginBottom: 12 },
  counter: { marginRight: 8 },
  bank: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
  // The same on every step, so that the figure under it does not move.
  top: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
  middle: { alignSelf: 'center' },
  done: { fontSize: 28, lineHeight: 34 },
  grow: { flex: 1 },
  address: { marginVertical: 16 },
});
