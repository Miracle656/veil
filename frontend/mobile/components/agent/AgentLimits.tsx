import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import type Animated from 'react-native-reanimated';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import {
  AGENT_PAYMENT_XLM,
  FUND_XLM,
  MAX_LIMIT_XLM,
  agentAddsShop,
  agentBuy,
  agentClosed,
  agentPay,
  changeLimit,
  changeList,
  checkNewRecipient,
  giveKey,
  isStillMine,
  proofOf,
  startVisit,
  takeKey,
  type AgentEnded,
  type AgentTold,
  type Shop,
  type Visit,
} from '../../services/agent';
import { useDoing } from '../../services/useDoing';
import { useRead } from '../../services/useRead';
import {
  ActionButton,
  Answer,
  BLOCK_SIDE,
  Field,
  Figure,
  Head,
  Icon,
  LedgerLink,
  Line,
  Note,
  Press,
  Reading,
  Screen,
  Shape,
  Sheet,
  SmallButton,
  Switch,
  TextLink,
  Trouble,
  Words,
  isUnderWay,
  sayBriefly,
  short,
  useGround,
  useMeasures,
  useStay,
} from '../kit';
import { AskSheet } from './AskSheet';
import { Boxes, HowMuch, shopIcon } from './parts';
import { forgetVisit, getKept, hasKey, keep, leftToday, refusedWords, useKept, useVisitRead, type Said } from './visit';

/** What a test wallet starts with: four payments a day, at two of its three shops. Market stays off the list, to see the wallet refuse. */
const FIRST_LIMIT = 4;
const FIRST_SHOPS = ['Cafe', 'Bookshop'];
/** After this a payment that was sent cannot come in any more. */
const STILL_POSSIBLE_MS = 4 * 60_000;

type Doing = { is: string; message?: string; link?: string | null } | null;

/**
 * Agent limits: a card of the deck, lilac. A test wallet is made for the visit, the
 * agent gets a key of its own with a limit for each day and a list of shops, and the
 * wallet refuses everything else.
 */
export function AgentLimits() {
  // Asked at once, not when the card has arrived: it is on this phone, and the button is right in the first frame.
  const look = useCallback(async () => {
    const why = await agentClosed();
    const { visit } = getKept();
    if (visit && (why || !(await isStillMine(visit)))) forgetVisit();
    return why;
  }, []);
  const closed = useRead(look);
  return <AsFarAsItIs closed={closed.is === 'ready' ? closed.value : null} />;
}

/** The screen for how far it has come: no test wallet, a wallet without a key, a key. */
export function AsFarAsItIs({ closed: why }: { closed: string | null }) {
  const now = useKept();
  if (!now.visit) return <First closed={why} />;
  return hasKey(now) ? <WithKey visit={now.visit} /> : <GiveKey visit={now.visit} />;
}

// ── 1. No test wallet yet ───────────────────────────────────────────────────

function First({ closed }: { closed: string | null }) {
  const { small } = useMeasures();
  const { doing, told } = useDoing<NonNullable<Doing>>();
  const make = async () => {
    const ended = await startVisit(told as AgentTold<Visit>);
    if (ended.is === 'sent') keep({ visit: ended.value, seen: null, said: null, unsure: null });
  };
  return (
    <Screen
      on="lilac"
      testID="agent-first"
      head={<Head title="Agent limits" />}
      foot={
        <ActionButton
          label="Make a test wallet"
          onPress={() => void make()}
          doing={doing}
          closed={closed}
          words={{ checking: 'Opening three test shops', sending: 'Making the test wallet' }}
          testID="agent-make"
        />
      }
    >
      <View style={styles.top}>
        <Words as="shout" style={small ? styles.statementSmall : styles.statement}>
          An agent that pays only the shops you pick
        </Words>
        <Words>It gets a key of its own and a limit for each day. Your passkey takes the key away.</Words>
      </View>
      <View style={styles.facts}>
        {['Make a test wallet for it', 'Set the limit, give it the key', 'Let it shop'].map((step, i) => (
          <Step key={step} number={i + 1}>
            {step}
          </Step>
        ))}
        <Words as="detail" muted style={styles.after}>
          The money in this wallet is not touched. Close the app and the test wallet is gone. Making it takes about half a minute.
        </Words>
      </View>
    </Screen>
  );
}

function Step({ number, children }: { number: number; children: string }) {
  const { line } = useGround();
  return (
    <View style={[styles.step, number > 1 && { borderTopWidth: 1, borderTopColor: line }]} accessible accessibilityLabel={`${number}. ${children}`}>
      <Words as="body" muted num style={styles.number}>
        {number}
      </Words>
      <Words as="label" style={styles.grow}>
        {children}
      </Words>
    </View>
  );
}

// ── 2. A wallet, and no key ─────────────────────────────────────────────────

function GiveKey({ visit }: { visit: Visit }) {
  const { said, seen } = useKept();
  const { line } = useGround();
  const gone = !!visit.key?.removed;
  const [limit, setLimit] = useState(Math.min(MAX_LIMIT_XLM, visit.key?.limitXlm ?? FIRST_LIMIT));
  const [picked, setPicked] = useState<readonly string[]>(FIRST_SHOPS);
  const { doing, busy, told } = useDoing<NonNullable<Doing>>();
  const agent = useAgent(visit);
  const read = useVisitRead(true, busy);
  const give = async () => {
    const recipients = visit.shops.filter(({ name }) => picked.includes(name)).map(({ address }) => address);
    const ended = await giveKey(visit, { limit: String(limit), recipients }, told as AgentTold<Visit>);
    if (ended.is === 'sent') keep({ visit: ended.value, seen: null, said: null });
  };
  return (
    <Screen
      on="lilac"
      testID="agent-give"
      head={<Head title="Agent limits" />}
      foot={<ActionButton label="Give it the key" onPress={() => void give()} doing={doing} why={picked.length ? null : 'Pick at least one shop.'} disabled={agent.busy} testID="agent-give-key" />}
    >
      <View style={styles.top}>
        <Words as="heading">How much a day?</Words>
        <HowMuch value={limit} most={MAX_LIMIT_XLM} onChange={setLimit} disabled={busy} />
        <Words as="detail" muted>
          {gone
            ? 'You took its key away. You can give it a new one.'
            : `The test wallet is ready${seen?.walletXlm != null ? `. It holds ${seen.walletXlm} test XLM` : ''}.`}
        </Words>
      </View>
      <View style={styles.facts}>
        <Words as="heading">Shops it may pay</Words>
        <Words as="detail" muted style={styles.under}>
          The wallet keeps this list, not the agent.
        </Words>
        {visit.shops.map((shop, i) => (
          <View key={shop.address} style={[styles.shop, i > 0 && { borderTopWidth: 1, borderTopColor: line }]}>
            <Icon name={shopIcon(shop.name)} size={26} weight={1.7} />
            <Words as="name" style={styles.grow} importantForAccessibility="no">
              {shop.name}
            </Words>
            <Switch
              label={shop.name}
              value={picked.includes(shop.name)}
              disabled={busy}
              onChange={(on) => setPicked((all) => (on ? [...all, shop.name] : all.filter((name) => name !== shop.name)))}
              testID={`pick-${shop.name}`}
            />
          </View>
        ))}
        {gone ? (
          <>
            <TextLink label="Let it try to pay without a key" onPress={() => void agent.shop(visit.shops[0])} testID="agent-without" />
            {agent.busy ? <Reading><Shape height={60} round={22} /></Reading> : said ? <SaidNote said={said} visit={visit} /> : null}
          </>
        ) : null}
        {read.is === 'failed' ? (
          <Words as="detail" muted style={styles.after}>
            {read.message}
          </Words>
        ) : null}
      </View>
    </Screen>
  );
}

// ── 3. With a key ───────────────────────────────────────────────────────────

/** What the agent does by itself, with its own key: one thing at a time. */
function useAgent(visit: Visit) {
  const [at, setAt] = useState<string | null>(null);
  const limit = visit.key?.limitXlm ?? 0;
  const finish = (ended: AgentEnded<unknown>, about: { name: string | null; good: string; address?: string }) => {
    const had = about.address ? (getKept().seen?.received[about.address] ?? null) : null;
    let said: Said | null = null;
    if (ended.is === 'sent') said = { tone: 'good', words: about.good, link: ended.link };
    else if (ended.is === 'wallet-refused') said = { tone: 'bad', words: refusedWords(ended.refusal, about.name, limit), refusal: ended.refusal };
    else if (ended.is === 'unknown') said = { tone: 'quiet', words: 'There was no answer, so it may have gone through. Veil keeps looking.', link: ended.link };
    else if (ended.is === 'refused') said = { tone: 'bad', words: ended.message };
    const unsure = ended.is === 'unknown' && about.address && about.name ? { shop: about.name, address: about.address, had, until: Date.now() + STILL_POSSIBLE_MS } : null;
    keep({ said, unsure });
    setAt(null);
  };
  const begin = (id: string) => {
    keep({ said: null });
    setAt(id);
  };
  useStay(at !== null);
  return {
    at,
    busy: at !== null,
    shop: async (shop: Shop) => {
      begin(shop.address);
      if (visit.veilPays) {
        const ended = await agentBuy(visit, shop, () => undefined);
        const item = ended.is === 'sent' ? ended.value.item : '';
        finish(ended, { name: shop.name, address: shop.address, good: `Bought from ${shop.name} for ${AGENT_PAYMENT_XLM} XLM: “${item}”` });
      } else {
        finish(await agentPay(visit, shop.address, () => undefined), { name: shop.name, address: shop.address, good: `Paid ${shop.name} ${AGENT_PAYMENT_XLM} XLM.` });
      }
    },
    addsItself: async (shop: Shop) => {
      begin('list');
      finish(await agentAddsShop(visit, shop.address, () => undefined), { name: null, good: `It put ${shop.name} on its own list. That must not happen: please tell us.` });
    },
  };
}

function WithKey({ visit }: { visit: Visit }) {
  const now = useKept();
  const { said, unsure, seen } = now;
  const { small } = useMeasures();
  const calm = useReduceMotion();
  const [sheet, setSheet] = useState<'limit' | 'list' | 'ask' | null>(null);
  /** The sheet for the limit begins anew each time it is opened, at the limit there is. */
  const [times, setTimes] = useState(0);
  const agent = useAgent(visit);
  const read = useVisitRead(true, agent.busy);
  const body = useRef<Animated.ScrollView>(null);
  const left = leftToday(now);
  const { again } = read;
  // The answer is the point: the page moves until it is above the button.
  useEffect(() => {
    if (!said) return;
    const soon = setTimeout(() => body.current?.scrollToEnd({ animated: !calm }), 60);
    return () => clearTimeout(soon);
  }, [said, calm]);
  // A sheet that is closed again gives the last word to what is here.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !agent.busy) again();
    wasBusy.current = agent.busy;
  }, [agent.busy, again]);

  const list = seen?.list ?? null;
  const others = list?.filter((address) => !visit.shops.some((shop) => shop.address === address)) ?? [];
  const shops: Shop[] = [...visit.shops, ...others.map((address) => ({ name: short(address), address }))];
  return (
    <>
      <Screen
        on="lilac"
        testID="agent-limits"
        bodyRef={body}
        head={<Head title="Agent limits" />}
        foot={<ActionButton label="Change the limit" onPress={() => { setTimes((n) => n + 1); setSheet('limit'); }} doing={null} disabled={agent.busy} testID="agent-change" />}
      >
        <View style={styles.top}>
          {left ? (
            <>
              <Figure size={small ? 64 : 84} label={`${left.left} of ${left.of} XLM left today`} live testID="agent-left">
                {`${left.left} OF ${left.of}`}
              </Figure>
              <Words muted style={styles.spend}>
                XLM the agent may still spend today
              </Words>
              <Boxes limit={Number(left.of)} spent={Number(left.of) - Number(left.left)} />
            </>
          ) : read.is === 'failed' || (read.is === 'ready' && seen) ? (
            <Trouble again={again} testID="agent-trouble">
              {read.is === 'failed' ? read.message : 'The agent’s limit could not be read just now.'}
            </Trouble>
          ) : (
            <Reading>
              <Shape width="62%" height={small ? 64 : 84} />
              <Shape width="80%" />
              <Shape height={small ? 56 : 72} round={18} />
            </Reading>
          )}
        </View>
        <View style={styles.facts}>
          <View style={styles.headline}>
            <Words as="heading" style={styles.grow}>
              Shops it may pay
            </Words>
            <TextLink label="Change" hint="Puts shops on the list, or takes them off" onPress={() => setSheet('list')} testID="agent-list" />
          </View>
          <Words as="detail" muted style={styles.under}>
            The wallet keeps this list, not the agent.
          </Words>
          {shops.map((shop, i) => (
            <ShopRow
              key={shop.address}
              shop={shop}
              first={i === 0}
              listed={list ? list.includes(shop.address) : null}
              pays={visit.veilPays && i < visit.shops.length ? 'Buy' : 'Pay'}
              busy={agent.at === shop.address}
              off={agent.busy || !!unsure}
              onPress={() => void agent.shop(shop)}
            />
          ))}
          {said ? (
            <SaidNote said={said} visit={visit} />
          ) : (
            <Note icon="agent" style={styles.note} testID="agent-hint">
              {agent.busy ? 'The agent asks the wallet. The wallet decides.' : 'Let it buy something. You see no passkey prompt, because it has its own key.'}
            </Note>
          )}
          {visit.veilPays ? <TextLink label="Ask Veil’s assistant to shop" onPress={agent.busy || unsure ? undefined : () => setSheet('ask')} style={styles.after} testID="agent-ask" /> : null}
        </View>
      </Screen>
      {/* The sheets stand outside the page, so that they stay when it scrolls. */}
      <LimitSheet key={times} visit={visit} visible={sheet === 'limit'} onClose={() => setSheet(null)} onChanged={again} />
      <ListSheet
        visit={visit}
        list={list}
        shops={shops}
        visible={sheet === 'list'}
        onClose={() => setSheet(null)}
        onChanged={again}
        onTry={(shop) => {
          setSheet(null);
          void agent.addsItself(shop);
        }}
      />
      <AskSheet visit={visit} visible={sheet === 'ask'} onClose={() => setSheet(null)} onSpent={again} />
    </>
  );
}

function ShopRow({ shop, first, listed, pays, busy, off, onPress }: { shop: Shop; first: boolean; listed: boolean | null; pays: 'Buy' | 'Pay'; busy: boolean; off: boolean; onPress: () => void }) {
  const { line } = useGround();
  const detail = listed === null ? null : listed ? `On your list. ${AGENT_PAYMENT_XLM} XLM a time` : 'Not on your list';
  const label = listed === false ? 'Try it' : pays;
  return (
    <View style={[styles.shop, !first && { borderTopWidth: 1, borderTopColor: line }]}>
      <Icon name={shopIcon(shop.name)} size={26} weight={1.7} />
      <View style={styles.grow} accessible accessibilityLabel={detail ? `${shop.name}. ${detail}.` : shop.name}>
        <Words as="name">{shop.name}</Words>
        {detail ? (
          <Words as="detail" muted>
            {detail}
          </Words>
        ) : null}
      </View>
      <SmallButton outline label={label} spoken={listed === false ? `Try it at ${shop.name}` : `${pays} at ${shop.name}`} busy={busy} disabled={off && !busy} onPress={onPress} testID={`shop-${shop.name}`} />
    </View>
  );
}

/** What happened last, in the wallet's words, with what can be looked up. */
function SaidNote({ said, visit }: { said: Said; visit: Visit }) {
  const [open, setOpen] = useState(false);
  const proof = said.refusal ? proofOf(visit, said.refusal) : null;
  const below = proof ? <TextLink label="Who said no" onPress={() => setOpen(true)} testID="agent-proof" /> : said.link ? <LedgerLink link={said.link} /> : null;
  return (
    <>
      <Note tone={said.tone} below={below} style={styles.note} testID="agent-said">
        {said.words}
      </Note>
      {proof ? (
        <Sheet visible={open} onClose={() => setOpen(false)} title="The wallet said no" testID="agent-proof-sheet">
          <Words muted style={styles.under}>
            Veil did not decide this, and neither did the agent. A contract on Stellar did, before anything was sent.
          </Words>
          <Line first name="Said no" value={proof.who} />
          <Line name="Its contract" value={short(proof.contract)} mono onPress={() => void Linking.openURL(`https://stellar.expert/explorer/testnet/contract/${proof.contract}`).catch(() => undefined)} />
          <Line name={`Error ${proof.code}`} value={proof.name} />
          <Line name="Sent" value="Nothing" />
          <Line name="Spent" value="0 XLM" />
        </Sheet>
      ) : null}
    </>
  );
}

// ── The sheets ──────────────────────────────────────────────────────────────

function LimitSheet({ visit, visible, onClose, onChanged }: { visit: Visit; visible: boolean; onClose: () => void; onChanged: () => void }) {
  const now = visit.key?.limitXlm ?? FIRST_LIMIT;
  const [limit, setLimit] = useState(now);
  const change = useDoing<NonNullable<Doing>>();
  const take = useDoing<NonNullable<Doing>>();
  const busy = change.busy || take.busy;
  useStay(busy);
  const setIt = async () => {
    take.clear();
    const ended = await changeLimit(visit, String(limit), change.told as AgentTold<Visit>);
    if (ended.is !== 'sent') return;
    keep({ visit: ended.value, said: null });
    onChanged();
    onClose();
    sayBriefly(`The agent may now spend ${limit} XLM a day.`);
  };
  const takeIt = async () => {
    change.clear();
    const ended = await takeKey(visit, take.told as AgentTold<Visit>);
    if (ended.is !== 'sent') return;
    keep({ visit: ended.value, seen: null, said: null, unsure: null });
    sayBriefly('The key is gone. Anything the agent tries now is refused.');
  };
  return (
    <Sheet visible={visible} onClose={onClose} on="lilac" title="How much a day?" held={busy} testID="agent-limit-sheet">
      <HowMuch value={limit} most={MAX_LIMIT_XLM} onChange={setLimit} disabled={busy} />
      <View style={styles.buttons}>
        <ActionButton
          label="Change it with your passkey"
          onPress={() => void setIt()}
          doing={change.doing}
          disabled={take.busy || limit === now}
          testID="agent-set-limit"
        />
        <ActionButton label="Take the key away" outline onPress={() => void takeIt()} doing={take.doing} disabled={change.busy} testID="agent-take-key" />
      </View>
      <Words as="detail" muted align="center">
        {`What it has spent today still counts. The test wallet began with ${FUND_XLM} XLM.`}
      </Words>
    </Sheet>
  );
}

function ListSheet({ visit, list, shops, visible, onClose, onChanged, onTry }: { visit: Visit; list: string[] | null; shops: Shop[]; visible: boolean; onClose: () => void; onChanged: () => void; onTry: (shop: Shop) => void }) {
  const { line } = useGround();
  const { doing, busy, told, clear } = useDoing<NonNullable<Doing>>();
  const [at, setAt] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [trouble, setTrouble] = useState<string | null>(null);
  useStay(busy);
  const change = async (what: 'add' | 'remove', { name, address }: Shop) => {
    setAt(address);
    const ended = await changeList(visit, what, address, told as AgentTold);
    setAt(null);
    if (ended.is !== 'sent') return;
    clear();
    setTyped('');
    // Shown at once: the wallet has it, and the reading that follows says the same.
    const { seen } = getKept();
    if (seen?.list) keep({ seen: { ...seen, list: what === 'add' ? [...seen.list, address] : seen.list.filter((one) => one !== address) } });
    onChanged();
    sayBriefly(what === 'add' ? `${name} is on the list.` : `${name} is off the list.`);
  };
  const add = () => {
    const checked = checkNewRecipient(typed, list ?? []);
    setTrouble(checked.ok ? null : checked.reason);
    if (checked.ok) void change('add', { name: short(checked.value), address: checked.value });
  };
  const target = visit.shops.find(({ address }) => list && !list.includes(address));
  return (
    <Sheet visible={visible} onClose={onClose} on="lilac" title="Shops it may pay" held={busy} testID="agent-list-sheet">
      <Words as="detail" muted style={styles.under}>
        Each change asks for your passkey once.
      </Words>
      {list === null ? (
        <Reading />
      ) : (
        shops.map((shop, i) => {
          const on = list.includes(shop.address);
          return (
            <View key={shop.address} style={[styles.shop, styles.lower, i > 0 && { borderTopWidth: 1, borderTopColor: line }]}>
              <Icon name={shopIcon(shop.name)} size={26} weight={1.7} />
              <Words as="name" style={styles.grow}>
                {shop.name}
              </Words>
              <SmallButton
                outline
                label={on ? 'Take off' : 'Put on'}
                spoken={on ? `Take ${shop.name} off the list` : `Put ${shop.name} on the list`}
                busy={at === shop.address}
                // An empty list would leave the key with nothing to pay: then it is taken away instead.
                disabled={(busy && at !== shop.address) || (on && list.length === 1)}
                onPress={() => void change(on ? 'remove' : 'add', shop)}
                testID={`list-${shop.name}`}
              />
            </View>
          );
        })
      )}
      {isUnderWay(doing) && doing?.is === 'passkey' ? (
        <Words as="detail" live style={styles.under}>
          Waiting for your passkey
        </Words>
      ) : null}
      <Answer doing={doing} />
      <Field
        label="Another address the agent may pay"
        placeholder="Another address"
        mono
        value={typed}
        onChange={(next) => {
          setTyped(next.trim());
          setTrouble(null);
        }}
        trouble={trouble}
        after={typed ? <SmallButton label="Put on" onPress={add} disabled={busy} testID="agent-add-address" /> : undefined}
        style={styles.after}
        testID="agent-address"
      />
      {target ? (
        <Press label={`Let the agent put ${target.name} on the list by itself`} disabled={busy} onPress={() => onTry(target)} style={styles.try} testID="agent-adds">
          <Words as="label" style={styles.grow}>{`Let the agent put ${target.name} on by itself`}</Words>
          <Icon name="go" size={20} />
        </Press>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  top: { paddingHorizontal: BLOCK_SIDE, paddingTop: 4, paddingBottom: 22, gap: 8 },
  facts: { paddingHorizontal: BLOCK_SIDE, paddingTop: 12, flexGrow: 1 },
  statement: { fontSize: 56, lineHeight: 61 },
  statementSmall: { fontSize: 42, lineHeight: 46 },
  step: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 48, paddingVertical: 8 },
  number: { width: 14 },
  after: { marginTop: 10 },
  under: { marginTop: 4, marginBottom: 6 },
  grow: { flex: 1, minWidth: 0 },
  headline: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  shop: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 72, paddingVertical: 10 },
  lower: { minHeight: 64, paddingVertical: 8 },
  spend: { marginTop: -8, marginBottom: 4 },
  note: { marginTop: 8, minHeight: 76 },
  buttons: { gap: 10, marginTop: 8, marginBottom: 10 },
  try: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, marginTop: 8 },
});
