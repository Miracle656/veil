import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { Doing } from '../../services/act';
import { formatGuardPrice, formatUsdc, readGuard, sumsOf, type GuardInspection, type MarketNow, type PerpsMarketInfo, type PositionNow } from '../../services/perps';
import { parseUnits } from '../../services/money';
import { useRead } from '../../services/useRead';
import { ActionButton, Answer, Button, Figure, Icon, Keypad, LedgerLink, Line, Reading, Row, Sheet, Trouble, Words, isUnderWay, useMeasures } from '../kit';
import { AssetMark } from './AssetMark';
import { dollars, gets, plain, positionWords, signed } from './words';

/** What the guard makes of its oracles when it gives no price. As on the website. */
const VERDICT: Record<GuardInspection['verdict'], string | null> = {
  Accepted: null,
  TooFewFreshFeeds: 'Too few oracles are up to date, so nothing trades until they are.',
  FeedsDisagree: 'The oracles disagree, so nothing trades until they agree again.',
  UnknownAsset: 'The guard does not price this asset.',
};
const STATE = { Fresh: 'Up to date', Outlier: 'Too far from the others', Stale: 'Too old', Missing: 'No answer' } as const;

const listed = (names: readonly string[]) => `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** Each oracle's price, and what the guard made of them. In the ticket when there is no price, and in the sheet of the markets. */
export function GuardSays({ info, calm }: { info: PerpsMarketInfo; /** Without the sentence that nothing trades. */ calm?: boolean }) {
  const look = useCallback(() => readGuard(info), [info]);
  const guard = useRead(look, { every: 30_000 });
  if (guard.is === 'reading') return <Reading />;
  if (guard.is === 'failed') return <Trouble again={guard.again}>{guard.message}</Trouble>;
  const { readings, price, verdict } = guard.value;
  return (
    <View testID="guard">
      {VERDICT[verdict] ? <Words live>{VERDICT[verdict]}</Words> : calm ? null : <Words live>The price guard had no price a moment ago. Veil reads it again.</Words>}
      <View style={styles.readings}>
        {readings.map((reading, i) => (
          <Line key={reading.source} first={i === 0} name={reading.source} value={reading.price !== null && reading.state === 'Fresh' ? dollars(formatGuardPrice(reading.price, info.digits)) : STATE[reading.state]} />
        ))}
        {price !== null ? <Line name="Used for every trade" value={dollars(formatGuardPrice(price, info.digits))} /> : null}
      </View>
      <Words as="detail" muted>
        {`${listed(info.sources)}, read on Stellar. Nothing opens or closes unless at least two are up to date and agree within ${info.toleranceBps / 100}%.`}
      </Words>
    </View>
  );
}

/** The markets with their prices, and under them where a price comes from. */
export function MarketSheet({ visible, onClose, markets, chosen, onChoose }: { visible: boolean; onClose: () => void; markets: MarketNow[] | null; chosen: PerpsMarketInfo; onChoose: (info: PerpsMarketInfo) => void }) {
  const [guard, setGuard] = useState(false);
  const leave = () => {
    setGuard(false);
    onClose();
  };
  return (
    <Sheet visible={visible} onClose={guard ? () => setGuard(false) : leave} title={guard ? `The price of ${chosen.code}` : 'Market'} testID="market-sheet">
      {guard ? (
        <View style={styles.answer}>
          <GuardSays info={chosen} calm />
          <Button label="Back to the markets" onPress={() => setGuard(false)} />
        </View>
      ) : (
        <>
          {(markets ?? []).map((market, i) => (
            <Row
              key={market.pair}
              first={i === 0}
              left={<AssetMark code={market.info.code} />}
              name={market.pair}
              detail={market.why ?? (market.price ? market.info.name : 'No price now')}
              sum={market.price ? dollars(market.price) : undefined}
              right={market.info.slug === chosen.slug ? <Icon name="check" size={22} weight={2.3} /> : <View style={styles.tick} />}
              arrow={false}
              label={[market.pair, market.info.name, market.price ? dollars(market.price) : 'No price now', market.info.slug === chosen.slug ? 'Chosen' : ''].filter(Boolean).join('. ')}
              onPress={() => onChoose(market.info)}
              testID={`market-${market.info.slug}`}
            />
          ))}
          {markets === null ? <Reading /> : null}
          <Line name={`Where the price of ${chosen.code} comes from`} value="See it" onPress={() => setGuard(true)} testID="see-guard" />
        </>
      )}
    </Sheet>
  );
}

/** How far back the line goes. */
export function PeriodSheet({ visible, onClose, periods, chosen, onChoose }: { visible: boolean; onClose: () => void; periods: { ms: number; words: string }[]; chosen: number; onChoose: (ms: number) => void }) {
  return (
    <Sheet visible={visible} onClose={onClose} title="How far back?" testID="period-sheet">
      {periods.map(({ ms, words }, i) => (
        <Row key={ms} first={i === 0} name={words} arrow={false} right={ms === chosen ? <Icon name="check" size={22} weight={2.3} /> : null} label={ms === chosen ? `${words}. Chosen` : words} onPress={() => onChoose(ms)} testID={`period-${ms}`} />
      ))}
    </Sheet>
  );
}

/** Any amount, typed. */
export function AmountSheet({ visible, onClose, ...rest }: { visible: boolean; onClose: () => void; margin: bigint; held: bigint | null; why: (typed: string) => string | null; onChoose: (margin: bigint) => void }) {
  return (
    <Sheet visible={visible} onClose={onClose} title="How much goes in?" on="sand" testID="amount-sheet">
      <Amount {...rest} />
    </Sheet>
  );
}
function Amount({ margin, held, why, onChoose }: { margin: bigint; held: bigint | null; why: (typed: string) => string | null; onChoose: (margin: bigint) => void }) {
  const { small } = useMeasures();
  // The first key begins a new amount.
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed ?? plain(margin);
  const units = parseUnits(shown);
  const trouble = typed && units ? why(typed) : null;
  return (
    <View style={styles.amount}>
      <Figure size={small ? 64 : 88} unit="USDC" live>
        {shown || '0'}
      </Figure>
      {held !== null ? <Line name="Ready to use" value={`${gets(held)} USDC`} /> : null}
      <Keypad value={typed ?? ''} onChange={setTyped} decimals={2} />
      <ActionButton label={units ? `Put in ${plain(units)} USDC` : 'Type an amount'} doing={null} why={trouble} disabled={!units} onPress={() => units && onChoose(units)} testID="use-amount" />
    </View>
  );
}

/** Closing a position: what it would give back, then what it gave. */
export function CloseSheet({ held, here, doing, onPress, onClose }: { held: PositionNow | null; here: string; doing: Doing<{ paid: bigint | null }> | null; onPress: () => void; onClose: () => void }) {
  // What it says stays while the sheet goes down.
  const [last, setLast] = useState(held);
  if (held && held !== last) setLast(held);
  const it = held ?? last;
  const sums = it ? sumsOf(it) : null;
  const sent = doing?.is === 'sent' ? doing : null;
  const paid = sent?.value.paid ?? null;
  const won = sums && paid !== null ? paid - sums.putIn : null;
  const name = it ? `Your ${it.leverage ? `${it.leverage}x ` : ''}${it.side}${it.pair === here ? '' : ` on ${it.pair}`}` : '';
  return (
    <Sheet visible={!!held} onClose={onClose} held={isUnderWay(doing)} title={sent ? 'It is closed' : 'Close it?'} shout on={sent ? (won !== null && won < 0n ? 'coral' : 'teal') : 'paper'} testID="close-sheet">
      {sent ? (
        <View style={styles.answer}>
          {paid !== null ? (
            <>
              <Figure size={88} unit="USDC" live>
                {formatUsdc(asPaid(paid))}
              </Figure>
              <Words>{resultWords(paid, sums?.putIn ?? null)}</Words>
            </>
          ) : (
            <Words live>What came back is in your spending account. How much could not be read just now.</Words>
          )}
          <LedgerLink link={sent.link} />
          <Button label="Done" onPress={onClose} testID="closed-done" />
        </View>
      ) : it && sums ? (
        <View style={styles.sums}>
          <Line first name={name} value={`${signed(sums.result)} USDC`} />
          <Line name="Fees to open, hold and close" value={`${formatUsdc(sums.fees)} USDC`} />
          <Line name="You get back about" value={`${formatUsdc(sums.back > 0n ? sums.back : 0n, 2)} USDC`} />
          <View style={styles.press}>
            <Answer doing={doing} />
            <ActionButton quiet label="Close it with your passkey" words={{ sending: 'Closing it' }} doing={doing} onPress={onPress} testID="close" />
          </View>
        </View>
      ) : it ? (
        <Words>{positionWords(it, here)}</Words>
      ) : null}
    </Sheet>
  );
}

/** What came back, rounded down to four decimals. */
const asPaid = (paid: bigint): bigint => (paid / 1_000n) * 1_000n;

/** "It is back in your spending account. You put in 5 USDC and lost 0.03, fees included." */
export function resultWords(paid: bigint, putIn: bigint | null): string {
  if (paid <= 0n) return 'Nothing was left of it.';
  const back = 'It is back in your spending account, ready to use.';
  if (putIn === null) return back;
  // From the figure that is shown, so that the two add up.
  const won = asPaid(paid) - putIn;
  const how = won === 0n ? 'got the same back' : `${won > 0n ? 'gained' : 'lost'} ${signed(won).slice(1)}`;
  return `${back} You put in ${plain(putIn)} USDC and ${how}, fees included.`;
}

const styles = StyleSheet.create({
  readings: { marginVertical: 6 },
  answer: { gap: 14, paddingTop: 8 },
  tick: { width: 22 },
  amount: { gap: 6, paddingTop: 6 },
  sums: { paddingTop: 8 },
  press: { gap: 12, paddingTop: 10 },
});
