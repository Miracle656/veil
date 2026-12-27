import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { Block, Button, Figure, Hairline, Head, LedgerLink, Note, Reading, Screen, SmallButton, Trouble, Words, isUnderWay } from '../components/kit';
import { ShowLink } from '../components/money/ShowLink';
import { sum, when } from '../components/money/words';
import type { Doing, Ended } from '../services/act';
import { getReady, readLinks, showLink, showOld, takeBack, TAKEN_FIRST, type CameBack, type LinkRow, type LinksNow, type MadeLink, type OldLinkRow } from '../services/moneyLink';
import { OnNetwork } from '../services/OnNetwork';
import { takeOldBack } from '../services/takeLink';
import { useDoing } from '../services/useDoing';
import { useRead } from '../services/useRead';

/** The money links this wallet made: what is open, what became of the others, and the money back at any time. */
export default function ClaimLinksScreen() {
  return <OnNetwork waiting={<Frame><Reading /></Frame>}>{() => <Links />}</OnNetwork>;
}

function Frame({ children }: { children: ReactNode }) {
  const router = useRouter();
  return (
    <Screen testID="claim-links-screen" head={<Head title="Money links" />} footOn="sand" foot={<Button label="Make a link" onPress={() => router.push('/send?mode=link')} testID="claim-links-make" />}>
      <Block on="sand">{children}</Block>
    </Screen>
  );
}

const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const WORDS: Record<LinkRow['is'], string> = {
  sent: 'Not confirmed yet',
  'did-not': 'It did not go through, and nothing left your account.',
  open: 'Not taken yet',
  'going-back': 'Taking it back',
  back: 'You took it back',
  taken: 'Somebody took it',
};
/** Only the link itself moves the XLM that got it ready, and this phone does not have the link. */
const outOfReach = (row: OldLinkRow) => row.is === 'over' && row.xlm > 0n && !row.unshared;
function oldWords(row: OldLinkRow): string {
  if (row.is === 'over') return outOfReach(row) ? `Nobody took it. Open the link yourself, and all of it comes back, with the ${sum(row.xlm, 'XLM')} that got it ready.` : 'Nobody took it';
  const back = `To have it back before ${day(row.until)}, open the link yourself.`;
  return row.is === 'ready' ? `An older link, ready for anybody. ${back}` : `An older link. ${back} For somebody with no wallet yet it needs 3.5 XLM first, and whoever takes the link keeps that.`;
}

/** "5 USDC and 3.5 XLM are back." */
const backWords = ({ coin, amount, xlm, left = 0n }: CameBack) =>
  (xlm > 0n ? `${sum(amount, coin)} and ${sum(xlm, 'XLM')} are back.` : `${sum(amount, coin)} ${amount === 10_000_000n ? 'is' : 'are'} back.`) + (left > 0n ? ` ${sum(left, 'XLM')} is still in the link. Open the link yourself to have that too.` : '');

function Links() {
  const router = useRouter();
  const { doing, busy, told, clear } = useDoing<Doing<any>>();
  const [of, setOf] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [shown, setShown] = useState<MadeLink | null>(null);
  const read = useRead(readLinks, { every: 20_000, pause: busy });
  const { again } = read;
  // Come back to after a link was made: it stands here at once.
  const first = useRef(true);
  useFocusEffect(useCallback(() => {
    if (first.current) first.current = false;
    else again();
  }, [again]));
  const now = read.is === 'ready' ? read.value : null;

  const unknown = doing?.is === 'unknown';
  useEffect(() => {
    if (!unknown) return;
    const timer = setInterval(again, 4_000);
    // By then the ledger has it or never will, and the list says which.
    const over = setTimeout(clear, 105_000);
    return () => {
      clearInterval(timer);
      clearTimeout(over);
    };
  }, [unknown, again, clear]);

  const run = async <T,>(name: string, work: () => Promise<Ended<T>>, sent: (value: T) => void) => {
    if (busy) return;
    setOf(name);
    setDone(null);
    const ended = await work();
    if (ended.is === 'sent') {
      sent(ended.value);
      clear();
    }
    again();
  };

  if (shown) return <ShowLink link={shown} onBack={() => setShown(null)} />;
  if (read.is === 'reading') return <Frame><Reading testID="claim-links-reading" /></Frame>;
  if (read.is === 'failed') return <Frame><Trouble again={again} testID="claim-links-error">Veil could not read your links.</Trouble></Frame>;

  const ticket = now && { network: now.network, account: now.account };
  const open = [...(now?.links ?? []).filter(({ is }) => is === 'open' || is === 'going-back'), ...(now?.old ?? [])];
  const any = !!now && now.links.length + now.old.length > 0;
  const said = (name: string) =>
    of !== name ? null : doing?.is === 'refused' ? (
      <Note tone={doing.message === TAKEN_FIRST ? 'quiet' : 'bad'} style={styles.note} testID="claim-links-refused">{doing.message}</Note>
    ) : unknown ? (
      <Note style={styles.note} below={<LedgerLink link={doing.link} />} testID="claim-links-unknown">Stellar has not said yet whether it went through. Veil keeps asking.</Note>
    ) : null;
  const button = (name: string, label: string, waiting: string, onPress: () => void, more: { outline?: boolean; spoken: string }) => {
    const mine = of === name && isUnderWay(doing);
    return <SmallButton label={mine ? (doing?.is === 'sending' ? waiting : doing?.is === 'passkey' ? 'Waiting for you' : 'Checking') : label} spoken={more.spoken} outline={more.outline} busy={mine} disabled={(busy && !mine) || unknown} onPress={onPress} testID={name} />;
  };

  return (
    <Frame>
      {done ? <Note tone="good" style={styles.note} testID="claim-links-feedback">{done}</Note> : null}
      {read.trouble ? <Note style={styles.note}>Veil could not read your links just now. This is from before.</Note> : null}
      <Words as="heading">{open.length ? 'Nobody took these yet' : any ? 'No link is open' : 'Money by link'}</Words>
      {open.length ? (
        <Totals open={open} />
      ) : (
        <Words style={styles.under} testID={any ? undefined : 'claim-links-empty-list'}>
          {any ? 'All of your links were taken, or you took them back.' : !now ? 'Open or make a wallet first.' : 'You send a link, and whoever opens it first takes the money. Your links stand here, and you can take the money back until somebody has it.'}
        </Words>
      )}
      {ticket && now
        ? now.links.map((row) => {
            const what = sum(row.amount, row.coin);
            const [show, back] = [`show-${row.address}`, `back-${row.address}`];
            return (
              <One key={row.address} name={what} detail={[row.at ? when(row.at) : null, row.note && `“${row.note}”`].filter(Boolean).join('. ')} says={WORDS[row.is]} testID={`claim-link-${row.address}`}>
                {said(show) ?? said(back)}
                {row.is === 'open' ? (
                  <View style={styles.across}>
                    {button(show, 'Show the link', 'One moment', () => void run(show, () => showLink(ticket, row, told), setShown), { spoken: `Show the link of ${what}` })}
                    {button(back, 'Take it back', 'Taking it back', () => void run(back, () => takeBack(ticket, row, told), (value: CameBack) => setDone(backWords(value))), { outline: true, spoken: `Take back ${what}` })}
                  </View>
                ) : row.is === 'did-not' ? (
                  <View style={styles.across}>
                    <SmallButton label="Make it again" outline onPress={() => router.push(`/send?mode=link&amount=${sum(row.amount, '').trim().replace(/,/g, '')}&asset=${row.coin}` as never)} testID={`again-${row.address}`} />
                  </View>
                ) : null}
              </One>
            );
          })
        : null}
      {ticket && now
        ? now.old.map((row) => {
            const what = sum(row.amount, row.coin);
            const [show, back, ready] = [`show-${row.id}`, `back-${row.id}`, `ready-${row.id}`];
            return (
              <One key={row.id} name={what} detail="" says={oldWords(row)} testID={`claim-link-${row.id}`}>
                {said(show) ?? said(back) ?? said(ready)}
                <View style={styles.across}>
                  {row.unshared && row.is !== 'over' ? button(show, 'Show the link', 'One moment', () => void run(show, () => showOld(ticket, row, told), setShown), { spoken: `Show the link of ${what}` }) : null}
                  {row.is === 'waiting' ? button(ready, 'Get it ready', 'Getting it ready', () => void run(ready, () => getReady(ticket, row, told), () => setDone('Anybody with the link can take it now, with or without a wallet.')), { spoken: `Get the link of ${what} ready` }) : null}
                  {row.is === 'over' ? button(back, outOfReach(row) ? `Take back only ${what}` : 'Take it back', 'Taking it back', () => void run(back, () => takeOldBack(ticket, row, told), (value: CameBack) => setDone(backWords(value))), { outline: outOfReach(row), spoken: outOfReach(row) ? `Take back only ${what}` : `Take back ${what}` }) : null}
                </View>
              </One>
            );
          })
        : null}
    </Frame>
  );
}

/** All that is in open links, by coin. */
function Totals({ open }: { open: Pick<LinksNow['links'][number], 'coin' | 'amount'>[] }) {
  return (
    <>
      {(['USDC', 'XLM'] as const).map((coin) => {
        const all = open.filter((one) => one.coin === coin).reduce((total, { amount }) => total + amount, 0n);
        return all > 0n ? <Figure key={coin} size={84} unit={coin} testID={`claim-links-total-${coin}`}>{sum(all, '').trim()}</Figure> : null;
      })}
    </>
  );
}

function One({ name, detail, says, children, testID }: { name: string; detail: string; says: string; children: ReactNode; testID: string }) {
  return (
    <View testID={testID}>
      <Hairline />
      <View style={styles.one}>
        <View accessible accessibilityLiveRegion="polite" accessibilityLabel={[name, says, detail].filter(Boolean).join('. ')}>
          <Words as="name">{name}</Words>
          <Words as="detail">{says}</Words>
          {detail ? <Words as="detail" muted>{detail}</Words> : null}
        </View>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  note: { marginBottom: 12 },
  under: { marginTop: 6, marginBottom: 16 },
  one: { gap: 12, paddingVertical: 16 },
  across: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
});
