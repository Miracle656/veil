import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import type { Contact } from '../../hooks/useContacts';
import type { AgentReply } from '../../lib/agentClient';
import { parseInlineMarkup, reviewProposedTransaction, type ProposalReview } from '../../lib/agentMessages';
import { openCashOutHandoff } from '../../lib/cashOutHandoff';
import { getNetwork, type VeilNetworkName } from '../../lib/network';
import { FACE } from '../../theme/type';
import type { Doing } from '../../services/act';
import { approve, paysTo, whyNot } from '../../services/proposal';
import { useDoing } from '../../services/useDoing';
import { ActionButton, Address, Block, Button, LedgerLink, Line, Note, SmallButton, useGround, useMeasures, Words, BLOCK_SIDE } from '../kit';
import { handOff, NOT_BUILT_ON_TESTNET } from './handOff';

/** "5.0000000 XLM" is 5 XLM. */
export const plain = (words: string): string => words.replace(/\b(\d+)\.(\d*?)0+(?=\s)/g, (_, whole: string, rest: string) => (rest ? `${whole}.${rest}` : whole));

/** One question, and what came of it. */
export type Turn = {
  id: string;
  asked: string;
  reply?: AgentReply;
  /** The spending account when it was asked. */
  account?: string | null;
  trouble?: string;
};

/** The assistant's prose. `**bold**` and `` `code` `` become letters of another weight, and nothing else in it is ever obeyed. */
function Prose({ children }: { children: string }) {
  return (
    <Words live>
      {parseInlineMarkup(children).map((part, i) =>
        part.style === 'plain' ? part.text : (
          <Words key={i} style={{ fontFamily: part.style === 'strong' ? FACE.interBold : FACE.mono }}>
            {part.text}
          </Words>
        ),
      )}
    </Words>
  );
}

export function AgentAnswer({ turn, first, contacts, network, children }: { turn: Turn; first: boolean; contacts: readonly Contact[]; network: VeilNetworkName; children?: ReactNode }) {
  const router = useRouter();
  const { line } = useGround();
  const { asked, reply, trouble } = turn;
  const next = reply ? handOff(reply, { asked, contacts, network }) : null;
  // Its words speak of a button. Where there is none, they would point at nothing.
  const words = reply && !(next && 'instead' in next) ? reply.response.trim() : '';
  const open = () => {
    if (!next || 'instead' in next) return;
    if (next.cashOut) openCashOutHandoff(next.cashOut, network, () => router.push(next.to));
    else router.push(next.to);
  };
  return (
    <View style={[styles.turn, !first && { borderTopWidth: 1, borderTopColor: line }]} testID="agent-turn">
      <Words as="heading" header={false}>
        {asked}
      </Words>
      {children}
      {trouble ? <Note tone="bad">{trouble}</Note> : null}
      {words ? <Prose>{words}</Prose> : null}
      {next && 'instead' in next ? <Words>{next.instead}</Words> : null}
      {next && 'to' in next ? <SmallButton label={next.label} onPress={open} style={styles.start} testID="agent-open" /> : null}
      {reply?.pendingTxXdr ? <Proposal xdr={reply.pendingTxXdr} account={turn.account ?? null} asked={asked} contacts={contacts} network={network} /> : null}
    </View>
  );
}

/** What was built, read from the transaction itself, and the two answers to it. */
function Proposal({ xdr, account, asked, contacts, network }: { xdr: string; account: string | null; asked: string; contacts: readonly Contact[]; network: VeilNetworkName }) {
  const router = useRouter();
  const { width } = useMeasures();
  const [declined, setDeclined] = useState(false);
  const { doing, busy, told } = useDoing<Doing>();
  if (network === 'testnet') {
    const send = handOff({ response: '', screenIntent: { screen: 'send', title: 'Send' } }, { asked, contacts, network });
    return (
      <>
        <Words>{NOT_BUILT_ON_TESTNET}</Words>
        {send && 'to' in send ? <SmallButton label={send.label} onPress={() => router.push(send.to)} style={styles.start} testID="agent-open" /> : null}
      </>
    );
  }
  let review: ProposalReview | null = null;
  try {
    review = reviewProposedTransaction(xdr, getNetwork().networkPassphrase);
  } catch {
    // Said below: it cannot be approved.
  }
  const why = whyNot(review, account);
  if (why || !review || !account) return <Note testID="agent-refused">{why ?? 'There is no spending account on this phone, so nothing can be approved here.'}</Note>;
  if (doing?.is === 'sent') {
    return (
      <Note tone="good" below={<LedgerLink link={doing.link} />} testID="agent-sent">
        {`Sent. ${review.operations.map(plain).join('. ')}.`}
      </Note>
    );
  }
  if (declined) return <Words muted>You said no. Nothing was sent.</Words>;
  return (
    <Block on="white" grow={false} style={styles.proposal} testID="agent-proposal">
      <Words as="heading">Do you approve this?</Words>
      <View>
        {review.operations.map((what, i) => (
          <Words key={i} as="label" style={styles.what}>
            {plain(what)}
          </Words>
        ))}
        {paysTo(xdr, getNetwork().networkPassphrase, account).map((address) => (
          <Address key={address} room={width - 4 * BLOCK_SIDE} style={styles.address}>
            {address}
          </Address>
        ))}
        <Line name="Network fee" value={`${Number(review.fee) / 1e7} XLM`} />
        {review.memo ? <Line name="Memo" value={review.memo} /> : null}
        <Line name="With" value="Real money" />
      </View>
      <ActionButton label="Approve with your passkey" onPress={() => void approve({ network, account }, xdr, told)} doing={doing} testID="agent-approve" />
      {busy || doing?.is === 'unknown' ? null : <Button label="No, leave it" outline onPress={() => setDeclined(true)} testID="agent-decline" />}
    </Block>
  );
}

const styles = StyleSheet.create({
  turn: { gap: 10, paddingVertical: 16 },
  start: { alignSelf: 'flex-start' },
  proposal: { borderRadius: 28, paddingBottom: 20, gap: 10, marginTop: 0 },
  what: { paddingVertical: 8 },
  address: { paddingBottom: 10 },
});
