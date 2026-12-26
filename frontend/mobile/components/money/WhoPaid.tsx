import { useMemo, useState, type ReactNode } from 'react';
import { Share, StyleSheet, View } from 'react-native';

import type { DepositsNow } from '../../services/deposits';
import { Address, Block, Button, Code, Figure, Head, Icon, Press, Screen, SmallButton, Stack, TextLink, Words, sayBriefly, short, useGround, useMeasures, type StackEntry } from '../kit';
import { GOOD_TO_KNOW, GoodToKnow } from './GoodToKnow';
import { LargeCode } from './LargeCode';
import { MoreAbout } from './MoreAbout';
import { NewAddress } from './NewAddress';
import { firstOpen, hasPaid, receipt, standing, stillToCome, whose, type One } from './people';
import { sum, sums } from './words';

export const WHO_PAID = 'Who paid?';

const share = (link: string) => void Share.share({ message: link }).catch(() => undefined);

/** Each person with their own address: the same account, and a number that says who paid. */
export function WhoPaid({ now, refresh }: { now: DepositsNow | null; refresh: () => Promise<void> }) {
  const { small, large: big } = useMeasures();
  const [picked, setPicked] = useState<string | null>(null);
  const [again, setAgain] = useState<string | null>(null);
  const [large, setLarge] = useState<One | null>(null);
  const [making, setMaking] = useState(false);
  const [more, setMore] = useState<string | null>(null);
  const [facts, setFacts] = useState(false);
  const network = now?.network ?? 'testnet';
  // Oldest at the top, so a new one comes in at the end, under the thumb.
  const all = useMemo(() => [...(now?.addresses ?? [])].reverse(), [now]);
  const [first, setFirst] = useState<string | null>(null);
  const [chosen, setChosen] = useState(false);
  // Chosen from what this phone kept, and once more when Stellar has answered. After that, who is
  // open does not change under somebody's finger when another one pays.
  if (now && !chosen && now.addresses.length && (first === null || now.look !== 'kept')) {
    setFirst(firstOpen(now.addresses));
    if (now.look !== 'kept') setChosen(true);
  }
  const open = [picked, first].find((id) => id && all.some((one) => one.address.id === id)) ?? all.at(-1)?.address.id ?? '';
  const now1 = all.find((one) => one.address.id === open);

  const people = all.map((one): StackEntry => {
    const { address, link } = one;
    const paid = hasPaid(one);
    // Its key is not on this phone: a list read back from a file can hold such a one.
    const away = address.on !== now?.account;
    const shown = again === address.id;
    const more = <TextLink label="More" hint={`Another name for ${address.name}, or off the list`} onPress={() => setMore(address.id)} testID="address-more" />;
    return {
      id: address.id,
      name: address.name,
      on: paid ? 'teal' : 'sand',
      words: standing(one),
      icon: paid ? 'check' : undefined,
      news: `${address.name} paid ${sums(one.cameIn.totals)}.`,
      content: (
        <>
          {away ? (
            <Words style={styles.away}>{`This address pays another account, ${short(address.on)}, and not the one that this phone has now. So Veil does not show it here to give away.`}</Words>
          ) : paid && !shown ? (
            <Paid one={one} />
          ) : (
            <ToGive one={one} paid={paid} network={network} onLarge={() => setLarge(one)} beside={paid ? null : more} />
          )}
          {paid || away ? (
            <View style={[styles.links, paid && !shown && styles.left]}>
              {paid && !away ? <TextLink label={shown ? 'Hide the address' : 'Show the address again'} onPress={() => setAgain(shown ? null : address.id)} testID="address-again" /> : null}
              {more}
            </View>
          ) : null}
        </>
      ),
      foot: paid || away ? undefined : <Button label={`Share ${whose(address.name)} pay link`} onPress={() => share(link)} testID="share-link" />,
    };
  });

  const sheets = (
    <>
      <NewAddress
        visible={making}
        onClose={() => setMaking(false)}
        first={!all.length}
        network={network}
        account={now?.account ?? null}
        onRead={() => {
          setMaking(false);
          void refresh();
          sayBriefly('The list is here again.');
        }}
        onMade={({ made, kept }) => {
          setMaking(false);
          setPicked(made.id);
          setAgain(null);
          void refresh();
          sayBriefly(kept ? `${whose(made.name)} address is ready. Share the pay link.` : 'This phone could not keep it. Save the list to a file, under More.', kept ? 2600 : 6000);
        }}
      />
      <MoreAbout one={all.find((one) => one.address.id === more) ?? null} network={network} onClose={() => setMore(null)} onChanged={() => void refresh()} />
      <GoodToKnow visible={facts} network={network} onClose={() => setFacts(false)} />
      <LargeCode visible={!!large} onClose={() => setLarge(null)} title={large ? `For ${large.address.name}` : ''} code={large?.address.address ?? ''} />
    </>
  );

  if (now && !all.length) {
    return (
      <Screen on="ink" footOn="sand" head={<Head title={WHO_PAID} />} foot={<Button label="Make the first one" onPress={() => setMaking(true)} testID="who-first" />} testID="who-paid">
        <Block on="sand">
          <Words as="shout">Give each person their own address</Words>
          <Words style={styles.how}>It is yours, with their name on it. When they pay, their card says Paid.</Words>
          {network === 'mainnet' ? <Words style={styles.how} testID="who-real">This is for real money. It is new, so begin with a small amount.</Words> : null}
          <TextLink label={GOOD_TO_KNOW} onPress={() => setFacts(true)} style={styles.know} testID="who-facts" />
        </Block>
        {sheets}
      </Screen>
    );
  }
  const missing = now?.unknown.length ?? 0;
  const old = now && (now.look === 'failed' || now.look === 'part');
  return (
    <Screen on="ink" still head={<Head title={WHO_PAID} />} testID="who-paid">
      <Top onNew={() => setMaking(true)} />
      {old || missing > 0 ? (
        <Words as="detail" muted style={styles.old} live>
          {old ? 'Stellar did not answer just now, so somebody may have paid since.' : `${missing === 1 ? 'One payment is' : `${missing} payments are`} for an address that is not on this list. The money is yours either way.`}
        </Words>
      ) : null}
      {now ? (
        <Stack
          people={people}
          open={open}
          need={now1 && hasPaid(now1) && again !== open ? (small ? 232 : 300) : undefined}
          // With large letters on a small phone the button would go below the edge: there the address scrolls.
          more={now1 && stillToCome(now1) && !(small && big) ? 38 : 0}
          onOpen={(id) => {
            setPicked(id);
            setAgain(null);
          }}
        />
      ) : null}
      {sheets}
    </Screen>
  );
}

function Top({ onNew }: { onNew: () => void }) {
  const { small, narrow, large } = useMeasures();
  const ground = useGround();
  return (
    <View style={[styles.top, small && styles.topSmall]}>
      <Words as="heading" header={false} style={[styles.line, small && styles.lineSmall, large && styles.lineLarge]}>{'Your own address,\nwith a name tag on it.'}</Words>
      {narrow && large ? (
        <Press label="New address" onPress={onNew} style={[styles.plus, { backgroundColor: ground.button }]} testID="who-new">
          <Icon name="plus" size={20} weight={2.4} color={ground.onButton} />
        </Press>
      ) : (
        <SmallButton label="New" spoken="New address" icon="plus" onPress={onNew} style={styles.new} testID="who-new" />
      )}
    </View>
  );
}

function Paid({ one }: { one: One }) {
  const { small } = useMeasures();
  const totals = sums(one.cameIn.totals);
  const others = one.cameIn.others.reduce<Record<string, bigint>>((all, { asset, amount }) => ({ ...all, [asset]: (all[asset] ?? 0n) + amount }), {});
  return (
    <>
      <Figure size={small ? 120 : 150} label={`${totals} came in`} testID="paid-figure">{`+${totals}`}</Figure>
      <Words style={styles.receipt}>{receipt(one)}</Words>
      {one.cameIn.others.length ? <Words as="detail" style={styles.receipt}>{`${sums(others)} came in too. It does not count toward what you asked for.`}</Words> : null}
    </>
  );
}

function ToGive({ one, paid, network, onLarge, beside }: { one: One; paid: boolean; network: DepositsNow['network']; onLarge: () => void; /** Stands beside the hint, so that both are seen above the button. */ beside: ReactNode }) {
  const { small } = useMeasures();
  const { address } = one;
  const rest = stillToCome(one);
  return (
    <>
      {rest ? <Words as="name" align="center" style={styles.rest}>{rest}</Words> : null}
      <Code size={small ? (paid ? 176 : 150) : 224} label={`QR code of ${whose(address.name)} address`} onPress={onLarge} style={[styles.code, small && styles.codeSmall]} testID="person-code">
        {address.address}
      </Code>
      <Address label={`${whose(address.name)} address`} style={styles.address}>{address.address}</Address>
      <View style={styles.hint}>
        <Words as="detail" muted={!paid} align="center" style={styles.words}>
          {paid ? 'This one was paid already. If somebody pays it again, you are paid twice.' : network === 'mainnet' ? 'Mainnet only. The pay link says how to pay.' : 'If a wallet can’t pay it, the pay link says how.'}
        </Words>
        {beside}
      </View>
      {address.asset && one.cameIn.others.length ? <Words as="detail" align="center">{`Something came in that is not ${address.asset}. It does not count toward ${address.amount === null ? 'it' : sum(address.amount, address.asset)}.`}</Words> : null}
    </>
  );
}

const styles = StyleSheet.create({
  how: { marginTop: 16 },
  know: { marginTop: 8, alignSelf: 'flex-start' },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingLeft: 20, paddingRight: 16, paddingTop: 2, paddingBottom: 20 },
  topSmall: { paddingTop: 0, paddingBottom: 12 },
  line: { fontSize: 24, lineHeight: 29, flexShrink: 1, paddingBottom: 4 },
  lineSmall: { fontSize: 22, lineHeight: 27 },
  lineLarge: { fontSize: 19, lineHeight: 23 },
  new: { paddingLeft: 14, paddingRight: 18, flexShrink: 0 },
  plus: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  old: { paddingHorizontal: 20, paddingBottom: 12, marginTop: -6 },
  code: { marginBottom: 12 },
  codeSmall: { marginBottom: 8 },
  address: { marginBottom: 6 },
  rest: { paddingBottom: 10 },
  receipt: { paddingTop: 6 },
  hint: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 },
  words: { flexShrink: 1 },
  links: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: 24 },
  left: { justifyContent: 'flex-start', paddingTop: 4 },
  away: { paddingVertical: 8 },
});
