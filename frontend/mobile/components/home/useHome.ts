import { useCallback, useEffect, useMemo, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';

import { useCurrency } from '../../hooks/useCurrency';
import { useNetwork } from '../../hooks/useNetwork';
import { usePolling } from '../../hooks/usePolling';
import { hydrateActivityFeed, useActivityFeed, useInitActivityFeed, type TxRecord } from '../../lib/activityFeed';
import { verifiedAsset } from '../../lib/assets';
import { namedCoin } from '../../lib/coinNames';
import { loadHorizonActivityPage } from '../../lib/horizonActivity';
import type { VeilNetworkName } from '../../lib/network';
import { noteHistory, walletOn, watchPayments } from '../../lib/newPayments';
import { recoverStoredWalletFeePayer } from '../../lib/passkeyLogin';
import { ensureBreadcrumbs } from '../../lib/walletBreadcrumbs';
import { ensureCorrectWalletAddress } from '../../lib/walletRepair';
import { toTheWalletThereIs } from '../../lib/whichWallet';
import { money } from '../../services/facts';
import { keyOf, readHome, readPrices, type Held, type HomeNow } from '../../services/home';
import { NetworkMoved } from '../../services/read';
import { NO_ANSWER, say } from '../../services/say';
import { BLEND_TEST_USDC_LABEL, isBlendTestUsdc } from '../../shared/lib/assets';
import { PATIENCE_MS, SLOW_MS } from './patience';

/** Money that is dollars has its cents; XLM only when there are some. */
export const sumOf = ({ code, units }: Pick<Held, 'code' | 'units'>): string => money(units, !/^(USD|EUR)/.test(code));

export interface Asset {
  key: string;
  code: string;
  name: string;
  /** What one is worth, or that it is a test. */
  about: string;
  sum: string;
  /** Veil does not know who made it, so it has no picture and is not in the total. */
  unknown?: true;
}

/** The figure of the silver card, and what it is of: "XLM", or nothing beside a sum of money. */
export interface Total {
  text: string;
  unit: string;
}

type Prices = Record<string, number | null>;
interface Last {
  /** The network and the wallet it was read for. */
  of: string;
  now: HomeNow;
  at: number;
  prices: Prices | null;
}
/** What was read last, so that Home is there at once when somebody comes back. Never shown for another wallet. */
let last: Last | null = null;

/**
 * Reads the money while somebody still answers the phone's lock, so that it is there when
 * the cover goes up. It only fills `last`: nothing is shown and nothing is sent. Home
 * reads for itself when it comes, also when this did not work.
 */
export async function readAhead(): Promise<void> {
  if (last) return;
  try {
    const now = await readHome();
    if (!now || last) return;
    const mine: Last = { of: `${now.network}|${now.address}`, now, at: Date.now(), prices: null };
    last = mine;
    const prices = await readPrices(now.network, now.held);
    if (last === mine) last = { ...mine, prices };
  } catch {
    // Home says what went wrong, when it is there.
  }
}

/** Once each time the app is started: it can be a payment, and even "nothing to do" costs two questions. */
let lookedForStranded = false;

const INDEXER = process.env.EXPO_PUBLIC_WRAITH_URL?.replace(/\/+$/, '') ?? null;

/** Everything Home shows of the person's money. It reads when Home comes to the front, and every 15 seconds there. */
export function useHome() {
  const { networkName } = useNetwork();
  const [found, setFound] = useState<{ on: VeilNetworkName; address: string | null } | null>(() => (last?.now.network === networkName ? { on: networkName, address: last.now.address } : null));
  const address = found?.on === networkName ? found.address : null;
  const of = walletOn(networkName, address ?? '');
  const [state, setState] = useState<{ of: string; now: HomeNow | null; at: number; prices: Prices | null; trouble: string | null }>(() =>
    last?.of === of ? { ...last, trouble: null } : { of, now: null, at: 0, prices: null, trouble: null },
  );
  const here = state.of === of ? state : null;

  const readMoney = useCallback(async () => {
    const failed = (trouble: string) => setState((was) => (was.of === of ? { ...was, trouble } : { of, now: null, at: 0, prices: null, trouble }));
    const late = setTimeout(() => failed(NO_ANSWER), PATIENCE_MS);
    try {
      const now = await readHome();
      clearTimeout(late);
      if (!now || `${now.network}|${now.address}` !== of) return;
      const before = last?.of === of ? last.prices : null;
      last = { of, now, at: Date.now(), prices: before };
      setState({ ...last, trouble: null });
      // The figures do not wait for the prices.
      const prices = await readPrices(now.network, now.held);
      if (last?.of === of) last = { ...last, prices };
      setState((was) => (was.of === of ? { ...was, prices } : was));
    } catch (error) {
      if (error instanceof NetworkMoved) return;
      failed(say(error));
    } finally {
      clearTimeout(late);
    }
  }, [of]);

  const activity = useActivityRows(address, networkName);
  const readRows = activity.read;
  const refresh = useCallback(async () => {
    if (address) await Promise.all([readMoney(), readRows()]);
  }, [address, readMoney, readRows]);

  // Each network has its own wallet, so its address is asked for again when the network changes,
  // and whenever somebody comes here: they may have made one, or removed the one there was.
  const router = useRouter();
  useFocusEffect(
    useCallback(() => {
      let there = true;
      ensureCorrectWalletAddress()
        .catch(() => null)
        .then(async (wallet) => {
          if (!there) return;
          if (wallet) return setFound((was) => (was?.on === networkName && was.address === wallet ? was : { on: networkName, address: wallet }));
          // Nobody stays on money without a wallet: the other one, or Welcome when there is none at all.
          const went = await toTheWalletThereIs().catch(() => 'here');
          if (went === 'here' || !there) return;
          setFound({ on: networkName, address: null });
          if (went === 'none') router.replace('/welcome');
        });
      return () => {
        there = false;
      };
    }, [networkName, router]),
  );

  /** Pressed by a person: the shapes come back, so that they see it is being asked. */
  const again = useCallback(async () => {
    setState((was) => (was.of === of && !was.now ? { ...was, trouble: null } : was));
    await refresh();
  }, [of, refresh]);

  const nothingYet = !!address && !here?.now && !here?.trouble;
  const [slowFor, setSlowFor] = useState<string | null>(null);
  useEffect(() => {
    if (!nothingYet) return;
    const slow = setTimeout(() => setSlowFor(of), SLOW_MS);
    return () => {
      clearTimeout(slow);
      setSlowFor(null);
    };
  }, [nothingYet, of]);

  useEffect(() => {
    if (!address) return;
    void ensureBreadcrumbs();
    if (lookedForStranded) return;
    lookedForStranded = true;
    // Money on a key that the wallet does not use is brought to the one in use.
    recoverStoredWalletFeePayer()
      .then((outcome) => (outcome.swept ? refresh() : undefined))
      .catch(() => undefined);
  }, [address, refresh]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );
  usePolling(() => void refresh(), 15_000, !!address);

  const words = useWords(here?.now ?? null, here?.prices ?? null);
  return { address, networkName, ...words, pooled: here?.now?.pooled ?? {}, at: here?.at ?? 0, trouble: here?.trouble ?? null, slow: nothingYet && slowFor === of, refresh, again, activity };
}

/** The figures as people read them. */
export function useWords(now: HomeNow | null, prices: Prices | null): { total: Total | null; assets: Asset[] | null } {
  const { format } = useCurrency();
  return useMemo(() => {
    if (!now) return { total: null, assets: null };
    const { network, held } = now;
    const xlm = held.find(({ issuer }) => issuer === null) ?? { code: 'XLM', issuer: null, units: 0n };
    const assets = held.map((one): Asset => ({
      key: keyOf(one),
      code: one.code,
      name: nameOf(one, network),
      about: aboutOf(one, network, prices, format),
      sum: sumOf(one),
      ...(isUnknown(one, network) && { unknown: true as const }),
    }));
    return { total: totalOf(network, held, prices, format) ?? { text: sumOf(xlm), unit: 'XLM' }, assets };
  }, [now, prices, format]);
}

/** Anybody can make a coin and give it any code: its issuer says whether Veil knows it. */
function isUnknown({ code, issuer }: Held, network: VeilNetworkName): boolean {
  return !!issuer && !isBlendTestUsdc(code, issuer, network) && !!namedCoin(`${code}:${issuer}`, network).unknown;
}

/**
 * Real money: everything in the person's own currency, when all of it has a price. A sum that leaves something out
 * is not a total. Only a coin that Veil does not know is left out, and its own line says so.
 */
function totalOf(network: VeilNetworkName, held: Held[], prices: Prices | null, format: (usd: number) => string): Total | null {
  if (network === 'testnet' || !prices) return null;
  let sum = 0;
  for (const one of held) {
    if (one.units === 0n || isUnknown(one, network)) continue;
    const price = prices[keyOf(one)];
    if (price == null) return null;
    sum += (Number(one.units) / 1e7) * price;
  }
  return { text: format(sum), unit: '' };
}

function nameOf({ code, issuer }: Held, network: VeilNetworkName): string {
  if (isBlendTestUsdc(code, issuer, network)) return BLEND_TEST_USDC_LABEL;
  // By its issuer too: a coin is its code and its issuer together.
  return verifiedAsset(code, issuer, network)?.name ?? (issuer ? namedCoin(`${code}:${issuer}`, network).asset : code);
}

function aboutOf(one: Held, network: VeilNetworkName, prices: Prices | null, format: (usd: number) => string): string {
  const { code, issuer } = one;
  const price = prices?.[keyOf(one)];
  if (network === 'testnet') {
    if (!issuer) return price ? `1 XLM is ${format(price)}` : 'Test money';
    return code.startsWith('USD') ? 'Test dollars' : 'Test money';
  }
  if (isUnknown(one, network)) return 'Not verified by Veil, so not in the total';
  if (price) return `1 ${code} is ${format(price)}`;
  return prices ? 'No price just now' : code;
}

/** Whose payments the feed holds now. */
let feedOf = '';

const NONE: TxRecord[] = [];

/**
 * The feed that Home and Activity share. `read` asks the network; what was there stays when it does not answer.
 * While the feed is empty, the payments that are there first are shown beside it: the feed gets only whole
 * pages, because notifications take what comes into it later for new.
 */
export function useActivityRows(address: string | null, networkName: VeilNetworkName): { rows: TxRecord[]; read: () => Promise<void>; settled: boolean; trouble: string | null } {
  const feed = useActivityFeed();
  const of = walletOn(networkName, address ?? '');
  const [state, setState] = useState<{ of: string; settled: boolean; trouble: string | null; first: TxRecord[] }>({ of, settled: false, trouble: null, first: NONE });
  const { settled, trouble, first } = state.of === of ? state : { settled: false, trouble: null, first: NONE };
  const rows = feed.length > 0 ? feed : first;
  useEffect(() => {
    if (feedOf === of) return;
    // The payments of the other money are gone at once, also when this one has no wallet yet.
    if (!address && (!feedOf || feedOf.startsWith(`${networkName}|`))) return;
    // Those of another wallet are gone before this one's are there.
    feedOf = of;
    watchPayments(of);
    hydrateActivityFeed([]);
  }, [address, networkName, of]);
  const read = useCallback(async () => {
    if (!address) return;
    const failed = (words: (before: string | null) => string) => setState((was) => ({ of, settled: true, trouble: words(was.of === of ? was.trouble : null), first: was.of === of ? was.first : NONE }));
    const wait = () => setTimeout(() => failed((before) => before ?? NO_ANSWER), PATIENCE_MS);
    let late = wait();
    const onPayments = (records: TxRecord[]) => {
      if (feedOf !== of) return;
      clearTimeout(late);
      if (records.length > 0) setState({ of, settled: true, trouble: null, first: records });
      // It answered, but the wallet's own payments can still come.
      else late = wait();
    };
    try {
      const page = await loadHorizonActivityPage(address, 25, undefined, { loud: true, onPayments });
      // First what is news from now on, then the payments.
      if (feedOf === of) await noteHistory(of, page.records);
      if (feedOf !== of) return;
      hydrateActivityFeed(page.records, { merge: true });
      setState({ of, settled: true, trouble: null, first: NONE });
    } catch (error) {
      failed(() => say(error));
    } finally {
      clearTimeout(late);
    }
  }, [address, of]);
  // The indexer adds what it knows, and only for real money: on the test network Horizon alone is asked.
  useInitActivityFeed(address, networkName === 'testnet' ? null : INDEXER);
  return { rows, read, settled, trouble };
}
